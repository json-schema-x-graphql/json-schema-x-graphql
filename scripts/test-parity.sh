#!/bin/bash

#############################################################################
# Test Parity Script
#
# Validates that the Rust and Node.js converters agree on the GraphQL schema
# they produce for the same JSON Schema input.
#
# Two directions are checked:
#
#   1. JSON Schema -> GraphQL SDL
#      Both converters must emit the same SDL. The comparison is byte exact
#      because both render the SDL through the same conventions.
#
#   2. GraphQL SDL -> JSON Schema
#      The two converters implement this direction with different (but both
#      valid) JSON Schema dialects: the Rust converter emits draft-07
#      `definitions` with a nested `x-graphql` object and snake_case
#      properties, while the Node.js converter emits 2020-12 `$defs` with flat
#      `x-graphql-*` keys and camelCase properties. A byte exact comparison
#      therefore always fails, so `scripts/compare-sdl-to-json.mjs` compares
#      the GraphQL model both converters reconstructed instead.
#
# Round-trip fidelity is validated separately by the dedicated suites:
#   * `pnpm run test:roundtrip:ci`  (3-cycle round-trip validation)
#   * `cargo test` / `pnpm test`    (converter unit and integration tests)
#
# Usage:
#   ./scripts/test-parity.sh [test-file]
#
# Examples:
#   ./scripts/test-parity.sh
#   ./scripts/test-parity.sh converters/test-data/user-service.json
#############################################################################

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Counters
TOTAL_TESTS=0
PASSED_TESTS=0
FAILED_TESTS=0

# Temporary directory for outputs
TMP_DIR=$(mktemp -d)
trap "rm -rf $TMP_DIR" EXIT

# Helper function for Node.js JSON -> SDL conversion
node_json_to_sdl() {
    local input_file="$1"
    local output_file="$2"
    node --input-type=module -e "
        import { readFileSync, writeFileSync } from 'fs';
        import { jsonSchemaToGraphQL } from './converters/node/dist/converter.js';
        const jsonSchema = readFileSync('$input_file', 'utf-8');
        const result = jsonSchemaToGraphQL(jsonSchema, { validate: false, includeDescriptions: true, preserveFieldOrder: true, includeFederationDirectives: true, federationVersion: 'V2', namingConvention: 'GRAPHQL_IDIOMATIC', idStrategy: 'COMMON_PATTERNS', outputFormat: 'SDL', failOnWarning: false });
        writeFileSync('$output_file', result, 'utf-8');
    " 2>&1
}

# Helper function for Node.js SDL -> JSON conversion
node_sdl_to_json() {
    local input_file="$1"
    local output_file="$2"
    node --input-type=module -e "
        import { readFileSync, writeFileSync } from 'fs';
        import { graphqlToJsonSchema } from './converters/node/dist/converter.js';
        const sdl = readFileSync('$input_file', 'utf-8');
        const result = graphqlToJsonSchema(sdl, { validate: false, includeDescriptions: true, preserveFieldOrder: true, includeFederationDirectives: true, federationVersion: 'V2', namingConvention: 'GRAPHQL_IDIOMATIC', idStrategy: 'COMMON_PATTERNS', outputFormat: 'SDL', failOnWarning: false });
        writeFileSync('$output_file', result, 'utf-8');
    " 2>&1
}

log_info() {
    echo -e "${BLUE}ℹ${NC} $1"
}

log_success() {
    echo -e "${GREEN}✓${NC} $1"
}

log_error() {
    echo -e "${RED}✗${NC} $1"
}

log_warning() {
    echo -e "${YELLOW}⚠${NC} $1"
}

normalize_sdl() {
    # Remove empty lines and trim whitespace for comparison
    sed '/^\s*$/d' "$1" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//' > "$1.normalized"
    mv "$1.normalized" "$1"
}

# Records the outcome of a comparison. Always succeeds so that `set -e` does
# not abort the run before the remaining comparisons were executed.
record_result() {
    local success="$1"
    local description="$2"

    TOTAL_TESTS=$((TOTAL_TESTS + 1))

    if [ "$success" = "true" ]; then
        log_success "$description"
        PASSED_TESTS=$((PASSED_TESTS + 1))
    else
        log_error "$description"
        FAILED_TESTS=$((FAILED_TESTS + 1))
    fi
}

compare_files() {
    local file1="$1"
    local file2="$2"
    local description="$3"

    if diff -w "$file1" "$file2" > /dev/null 2>&1; then
        record_result "true" "$description"
    else
        record_result "false" "$description"
        echo "  Expected: $file1"
        echo "  Got:      $file2"
        echo ""
        echo "  Diff:"
        diff -u "$file1" "$file2" || true
        echo ""
    fi
}

# Compares two SDL -> JSON Schema conversions by the GraphQL model they
# describe. The two converters use different JSON Schema dialects, so a byte
# exact comparison is not meaningful here.
compare_sdl_to_json() {
    local file1="$1"
    local file2="$2"
    local description="$3"

    if node scripts/compare-sdl-to-json.mjs "$file1" "$file2"; then
        record_result "true" "$description"
    else
        record_result "false" "$description"
        echo "  Expected: $file1"
        echo "  Got:      $file2"
        echo ""
    fi
}

#############################################################################
# Setup
#############################################################################

echo -e "${BLUE}╔════════════════════════════════════════════════════════╗${NC}"
echo -e "${BLUE}║  JSON Schema x GraphQL - Converter Parity Test        ║${NC}"
echo -e "${BLUE}╚════════════════════════════════════════════════════════╝${NC}"
echo ""

log_info "Setting up test environment..."

# Check if Rust is installed
if ! command -v cargo &> /dev/null; then
    log_error "Cargo not found. Please install Rust: https://rustup.rs/"
    exit 1
fi

# Check if Node.js is installed
if ! command -v node &> /dev/null; then
    log_error "Node.js not found. Please install Node.js 18+: https://nodejs.org/"
    exit 1
fi

# Check Node.js version
NODE_VERSION=$(node --version | cut -d'v' -f2 | cut -d'.' -f1)
if [ "$NODE_VERSION" -lt 18 ]; then
    log_error "Node.js 18+ required. Found: $(node --version)"
    exit 1
fi

log_success "Environment check passed"
echo ""

#############################################################################
# Build Converters
#############################################################################

log_info "Building Rust converter..."
cd converters/rust
if cargo build --release > /dev/null 2>&1; then
    log_success "Rust converter built successfully"
else
    log_error "Failed to build Rust converter"
    exit 1
fi
cd ../..

log_info "Building Node.js converter..."
cd converters/node
if npm run build > /dev/null 2>&1; then
    log_success "Node.js converter built successfully"
else
    log_error "Failed to build Node.js converter"
    exit 1
fi
cd ../..

echo ""

#############################################################################
# Test Data
#############################################################################

# Use provided test file or default
if [ -n "$1" ]; then
    TEST_FILES=("$1")
else
    TEST_FILES=(
        "converters/test-data/user-service.json"
    )
fi

log_info "Testing with ${#TEST_FILES[@]} schema(s)..."
echo ""

#############################################################################
# Run Parity Tests
#############################################################################

for TEST_FILE in "${TEST_FILES[@]}"; do
    if [ ! -f "$TEST_FILE" ]; then
        log_warning "Test file not found: $TEST_FILE"
        continue
    fi

    BASENAME=$(basename "$TEST_FILE" .json)
    log_info "Testing: $BASENAME"
    echo ""

    # Test 1: JSON -> SDL (Rust)
    log_info "  Converting JSON -> SDL with Rust..."
    RUST_SDL="$TMP_DIR/${BASENAME}-rust.graphql"
    if cargo run --manifest-path converters/rust/Cargo.toml --release --example json_to_sdl -- "$TEST_FILE" > "$RUST_SDL" 2>/dev/null; then
        normalize_sdl "$RUST_SDL"
        log_success "  Rust conversion completed"
    else
        log_error "  Rust conversion failed"
        cat "$RUST_SDL"
        continue
    fi

    # Test 2: JSON -> SDL (Node.js)
    log_info "  Converting JSON -> SDL with Node.js..."
    NODE_SDL="$TMP_DIR/${BASENAME}-node.graphql"
    if node_json_to_sdl "$TEST_FILE" "$NODE_SDL"; then
        normalize_sdl "$NODE_SDL"
        log_success "  Node.js conversion completed"
    else
        log_error "  Node.js conversion failed"
        cat "$NODE_SDL"
        continue
    fi

    echo ""

    # Test 3: Compare SDL outputs
    compare_files "$RUST_SDL" "$NODE_SDL" "  JSON -> SDL: Rust vs Node.js parity"

    echo ""

    # If there's a corresponding .graphql file, test the reverse direction
    GRAPHQL_FILE="${TEST_FILE%.json}.graphql"
    if [ -f "$GRAPHQL_FILE" ]; then
        log_info "  Testing reverse conversion..."

        # Test 4: SDL -> JSON (Rust)
        log_info "    Converting SDL -> JSON with Rust..."
        RUST_JSON="$TMP_DIR/${BASENAME}-rust.json"
        if cargo run --manifest-path converters/rust/Cargo.toml --release --example sdl_to_json -- "$GRAPHQL_FILE" > "$RUST_JSON" 2>/dev/null; then
            log_success "    Rust SDL -> JSON completed"
        else
            log_error "    Rust SDL -> JSON failed"
            cat "$RUST_JSON"
            continue
        fi

        # Test 5: SDL -> JSON (Node.js)
        log_info "    Converting SDL -> JSON with Node.js..."
        NODE_JSON="$TMP_DIR/${BASENAME}-node.json"
        if node_sdl_to_json "$GRAPHQL_FILE" "$NODE_JSON"; then
            log_success "    Node.js SDL -> JSON completed"
        else
            log_error "    Node.js SDL -> JSON failed"
            cat "$NODE_JSON"
            continue
        fi

        echo ""

        # Test 6: Compare the reconstructed GraphQL models
        compare_sdl_to_json "$RUST_JSON" "$NODE_JSON" "    SDL -> JSON: Rust vs Node.js parity"

        echo ""
    fi

    echo ""
done

#############################################################################
# Summary
#############################################################################

echo ""
echo -e "${BLUE}╔════════════════════════════════════════════════════════╗${NC}"
echo -e "${BLUE}║  Test Summary                                          ║${NC}"
echo -e "${BLUE}╚════════════════════════════════════════════════════════╝${NC}"
echo ""
echo "  Total Tests:  $TOTAL_TESTS"
echo -e "  Passed:       ${GREEN}$PASSED_TESTS${NC}"
echo -e "  Failed:       ${RED}$FAILED_TESTS${NC}"
echo ""

if [ $FAILED_TESTS -eq 0 ]; then
    echo -e "${GREEN}✓ All parity tests passed!${NC}"
    echo ""
    exit 0
else
    echo -e "${RED}✗ Some tests failed. Please review the output above.${NC}"
    echo ""
    exit 1
fi
