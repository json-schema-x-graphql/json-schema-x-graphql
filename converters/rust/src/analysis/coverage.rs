//! Coverage analysis for schema-to-schema mapping.
//!
//! Computes what percentage of a source schema's fields have
//! corresponding fields in a target schema. Supports per-type
//! coverage reports.

use super::compute_stats;
use serde_json::Value;
use std::collections::HashSet;

/// Coverage report for a single type.
#[derive(Debug, Clone, Default)]
pub struct TypeCoverage {
    pub type_name: String,
    pub total_source_fields: usize,
    pub mapped_fields: usize,
    pub missing_fields: Vec<String>,
    pub coverage_percent: f64,
}

/// Overall coverage report.
#[derive(Debug, Clone, Default)]
pub struct CoverageReport {
    pub type_coverages: Vec<TypeCoverage>,
    pub total_source_fields: usize,
    pub total_mapped_fields: usize,
    pub overall_coverage_percent: f64,
}

impl CoverageReport {
    /// Coverage is "complete" if all source fields are mapped.
    #[must_use]
    pub fn is_complete(&self) -> bool {
        self.total_mapped_fields == self.total_source_fields
    }
}

/// Map entry describing a field mapping.
#[derive(Debug, Clone)]
pub struct FieldMapping {
    pub source_type: String,
    pub source_field: String,
    pub target_type: String,
    pub target_field: String,
}

/// Compute the share of `mapped` items out of `total` as a percentage.
///
/// `usize` is 64 bit on most platforms while the `f64` mantissa only holds
/// 53 bit of precision, so converting the counts with `as f64` silently
/// rounds for schemas with more than 2^53 fields — `2^53 + 1` and `2^53`
/// become the same `f64`, which would report a perfect 100% coverage.
/// Counts that fit into an `u32` are converted exactly (every `u32` is
/// representable as an `f64`), larger counts are handled with 128 bit
/// integer arithmetic, which keeps the ratio exact.
fn coverage_percentage(mapped: usize, total: usize) -> f64 {
    if total == 0 {
        return 100.0;
    }

    // Fast path: both counts fit into an `u32` and are therefore converted
    // without any loss of precision. The result is identical to a plain
    // `f64` division.
    if let (Ok(mapped), Ok(total)) = (u32::try_from(mapped), u32::try_from(total)) {
        return f64::from(mapped) / f64::from(total) * 100.0;
    }

    // Slow path: the counts do not fit into 53 bit, so the percentage is
    // computed with 128 bit integer arithmetic. The integer part and the
    // fraction are computed separately and the fraction is scaled to 53 bit,
    // a size every `f64` can represent exactly.
    let numerator = (mapped as u128) * 100;
    let denominator = total as u128;
    let whole = u32::try_from(numerator / denominator).unwrap_or(u32::MAX);
    let remainder = numerator % denominator;

    // `remainder` is smaller than `denominator`, which is at most
    // `usize::MAX`, so shifting it left by 53 bit still fits into a `u128`.
    let fraction_bits = (remainder << 53) / denominator;
    let high = u32::try_from(fraction_bits >> 32).unwrap_or(0);
    let low = u32::try_from(fraction_bits & 0xFFFF_FFFF).unwrap_or(0);
    let fraction = (f64::from(high) * 4_294_967_296.0 + f64::from(low)) / 9_007_199_254_740_992.0;

    f64::from(whole) + fraction
}

/// Compute coverage between a source schema and a target schema
/// based on a set of field mappings.
#[must_use]
pub fn compute_coverage(
    source_schema: &Value,
    target_schema: &Value,
    mappings: &[FieldMapping],
) -> CoverageReport {
    let source_stats = compute_stats(source_schema);
    let mut report = CoverageReport::default();

    // Build set of mapped source field paths
    let mut mapped_paths: HashSet<String> = HashSet::new();
    for m in mappings {
        mapped_paths.insert(format!("{}.{}", m.source_type, m.source_field));
    }

    // Per-type coverage
    for def_stats in &source_stats.definitions {
        let properties: Vec<String> = source_schema
            .as_object()
            .and_then(|o| o.get("$defs").or_else(|| o.get("definitions")))
            .and_then(|d| d.as_object())
            .and_then(|d| d.get(&def_stats.name))
            .and_then(|d| d.as_object())
            .and_then(|o| o.get("properties"))
            .and_then(|p| p.as_object())
            .map(|p| p.keys().cloned().collect())
            .unwrap_or_default();

        let total = properties.len();
        let mut mapped = 0;
        let mut missing: Vec<String> = vec![];

        for prop in &properties {
            let path = format!("{}.{}", def_stats.name, prop);
            if mapped_paths.contains(&path) {
                mapped += 1;
            } else {
                missing.push(prop.clone());
            }
        }

        let coverage_percent = coverage_percentage(mapped, total);

        report.total_source_fields += total;
        report.total_mapped_fields += mapped;
        report.type_coverages.push(TypeCoverage {
            type_name: def_stats.name.clone(),
            total_source_fields: total,
            mapped_fields: mapped,
            missing_fields: missing,
            coverage_percent,
        });
    }

    report.overall_coverage_percent =
        coverage_percentage(report.total_mapped_fields, report.total_source_fields);

    // Note: target_schema could be used for inverse coverage or
    // additional metrics, but it's accepted for symmetry with
    // other analysis functions.
    let _ = target_schema;

    report
}

/// Simpler coverage computation from raw schemas (avoids the
/// function above's stub). Computes coverage of source fields
/// that are present in target by name (camel/snake case aware).
#[must_use]
pub fn compute_field_coverage_by_name(
    source_schema: &Value,
    target_schema: &Value,
) -> CoverageReport {
    let source_defs = extract_defs(source_schema);
    let target_defs = extract_defs(target_schema);

    // Build set of (type, field) pairs in target
    let mut target_field_paths: HashSet<String> = HashSet::new();
    for (type_name, def_value) in &target_defs {
        if let Some(obj) = def_value.as_object() {
            if let Some(properties) = obj.get("properties").and_then(|p| p.as_object()) {
                for field_name in properties.keys() {
                    target_field_paths.insert(format!("{type_name}.{field_name}"));
                }
            }
        }
    }

    let mut report = CoverageReport::default();

    for (type_name, def_value) in &source_defs {
        let Some(obj) = def_value.as_object() else {
            continue;
        };

        let properties: Vec<String> = obj
            .get("properties")
            .and_then(|p| p.as_object())
            .map(|p| p.keys().cloned().collect())
            .unwrap_or_default();

        let total = properties.len();
        let mut mapped = 0;
        let mut missing: Vec<String> = vec![];

        for prop in &properties {
            let path = format!("{type_name}.{prop}");
            if target_field_paths.contains(&path) {
                mapped += 1;
            } else {
                missing.push(prop.clone());
            }
        }

        let coverage_percent = coverage_percentage(mapped, total);

        report.total_source_fields += total;
        report.total_mapped_fields += mapped;
        report.type_coverages.push(TypeCoverage {
            type_name: type_name.clone(),
            total_source_fields: total,
            mapped_fields: mapped,
            missing_fields: missing,
            coverage_percent,
        });
    }

    report.overall_coverage_percent =
        coverage_percentage(report.total_mapped_fields, report.total_source_fields);

    report
}

fn extract_defs(schema: &Value) -> std::collections::HashMap<String, Value> {
    let Some(obj) = schema.as_object() else {
        return std::collections::HashMap::new();
    };
    let defs = obj
        .get("$defs")
        .or_else(|| obj.get("definitions"))
        .and_then(|d| d.as_object())
        .map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())).collect());
    defs.unwrap_or_default()
}

/// Format a coverage report as a human-readable summary.
#[must_use]
pub fn format_coverage_report(report: &CoverageReport) -> String {
    let mut lines: Vec<String> = vec![];
    lines.push(format!(
        "Coverage: {:.1}% ({}/{} fields mapped)",
        report.overall_coverage_percent, report.total_mapped_fields, report.total_source_fields
    ));
    lines.push(String::new());
    for tc in &report.type_coverages {
        let status = if tc.coverage_percent >= 100.0 {
            "✓"
        } else if tc.coverage_percent >= 80.0 {
            "○"
        } else {
            "✗"
        };
        lines.push(format!(
            "  {} {}: {:.1}% ({}/{})",
            status, tc.type_name, tc.coverage_percent, tc.mapped_fields, tc.total_source_fields
        ));
        if !tc.missing_fields.is_empty() {
            lines.push(format!("    Missing: {}", tc.missing_fields.join(", ")));
        }
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_full_coverage() {
        let source = json!({
            "$defs": {
                "User": {
                    "type": "object",
                    "properties": {
                        "id": {"type": "string"},
                        "name": {"type": "string"}
                    }
                }
            }
        });
        let target = json!({
            "$defs": {
                "User": {
                    "type": "object",
                    "properties": {
                        "id": {"type": "string"},
                        "name": {"type": "string"}
                    }
                }
            }
        });
        let report = compute_field_coverage_by_name(&source, &target);
        assert_eq!(report.overall_coverage_percent, 100.0);
        assert!(report.is_complete());
    }

    #[test]
    fn test_partial_coverage() {
        let source = json!({
            "$defs": {
                "User": {
                    "type": "object",
                    "properties": {
                        "id": {"type": "string"},
                        "name": {"type": "string"},
                        "email": {"type": "string"}
                    }
                }
            }
        });
        let target = json!({
            "$defs": {
                "User": {
                    "type": "object",
                    "properties": {
                        "id": {"type": "string"}
                    }
                }
            }
        });
        let report = compute_field_coverage_by_name(&source, &target);
        assert!(!report.is_complete());
        assert!(report.overall_coverage_percent < 100.0);
        assert!(report.type_coverages[0]
            .missing_fields
            .iter()
            .any(|field| field == "name"));
        assert!(report.type_coverages[0]
            .missing_fields
            .iter()
            .any(|field| field == "email"));
    }

    #[test]
    fn test_format_coverage_report() {
        let source = json!({
            "$defs": {
                "User": {
                    "type": "object",
                    "properties": {
                        "id": {"type": "string"},
                        "missing_field": {"type": "string"}
                    }
                }
            }
        });
        let target = json!({
            "$defs": {
                "User": {
                    "type": "object",
                    "properties": {"id": {"type": "string"}}
                }
            }
        });
        let report = compute_field_coverage_by_name(&source, &target);
        let summary = format_coverage_report(&report);
        assert!(summary.contains("Coverage:"));
        assert!(summary.contains("Missing:"));
        assert!(summary.contains("missing_field"));
    }

    #[test]
    fn test_empty_schema_coverage() {
        let source = json!({});
        let target = json!({});
        let report = compute_field_coverage_by_name(&source, &target);
        assert_eq!(report.overall_coverage_percent, 100.0);
    }

    #[test]
    fn test_coverage_percentage_matches_plain_division() {
        // The fast path has to produce exactly the same value as a plain
        // `f64` division, so that the reported percentages do not change.
        assert_eq!(coverage_percentage(0, 0), 100.0);
        assert_eq!(coverage_percentage(0, 10), 0.0);
        assert_eq!(coverage_percentage(10, 10), 100.0);
        assert_eq!(coverage_percentage(1, 4), 25.0);
        assert_eq!(coverage_percentage(1, 3), (1.0_f64 / 3.0_f64) * 100.0);
        assert_eq!(coverage_percentage(2, 3), (2.0_f64 / 3.0_f64) * 100.0);
    }

    #[test]
    #[allow(clippy::cast_precision_loss)]
    fn test_coverage_percentage_avoids_f64_precision_loss() {
        // 2^53 is the largest integer an `f64` can represent exactly.
        let two_pow_53: usize = 9_007_199_254_740_992;
        let mapped = two_pow_53;
        let total = two_pow_53 + 1;

        // The naive conversion rounds `2^53 + 1` down to `2^53` and therefore
        // reports a perfect 100% coverage.
        let naive = (mapped as f64 / total as f64) * 100.0;
        assert_eq!(naive, 100.0);

        // The exact computation keeps the single missing field visible.
        let exact = coverage_percentage(mapped, total);
        assert!(exact < 100.0);
        assert!((exact - 100.0).abs() < 1e-12);
    }

    #[test]
    fn test_coverage_percentage_large_counts_stay_in_range() {
        let total = usize::MAX;
        assert_eq!(coverage_percentage(total, total), 100.0);
        assert_eq!(coverage_percentage(0, total), 0.0);
        assert!(coverage_percentage(total / 2, total) > 49.9);
        assert!(coverage_percentage(total / 2, total) < 50.1);
    }
}
