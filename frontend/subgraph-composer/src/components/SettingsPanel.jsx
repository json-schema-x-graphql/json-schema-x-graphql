import React, { useState } from "react";
import "./SettingsPanel.css";
import {
  Button,
  Badge,
  Switch,
  Select,
  SegmentedControl,
  Tabs,
  Icon,
} from "./ui/index.js";

const THEME_OPTIONS = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

/* A single settings row: label + description on the left, control on the right. */
function SettingRow({ label, description, children, htmlFor }) {
  return (
    <div className="setting-row">
      <div className="setting-row__text">
        <span className="setting-row__label" id={htmlFor}>
          {label}
        </span>
        {description && (
          <span className="setting-row__desc">{description}</span>
        )}
      </div>
      <div className="setting-row__control">{children}</div>
    </div>
  );
}

export default function SettingsPanel({
  settings,
  onUpdateSetting,
  onSaveSettings,
  onResetDefaults,
  isDirty,
  onClose,
  theme,
  onThemeChange,
}) {
  const [activeTab, setActiveTab] = useState("converter");

  const handleSave = () => {
    onSaveSettings(settings);
  };

  const handleReset = () => {
    if (window.confirm("Reset all settings to defaults?")) {
      onResetDefaults();
    }
  };

  const tabs = [
    { value: "converter", label: "Converter" },
    { value: "ui", label: "UI & Display" },
    { value: "features", label: "Features" },
  ];

  return (
    <div className="settings-panel">
      <Tabs
        items={tabs}
        value={activeTab}
        onChange={setActiveTab}
        className="settings-tabs"
        ariaLabel="Settings sections"
      />

      <div className="settings-content">
        {/* CONVERTER */}
        {activeTab === "converter" && (
          <div className="settings-section">
            <h3>Converter configuration</h3>

            <SettingRow
              label="Validate schemas"
              description="Validate JSON Schemas before conversion"
            >
              <Switch
                checked={settings.validate}
                onChange={(v) => onUpdateSetting("validate", v)}
                aria-label="Validate Schemas"
              />
            </SettingRow>

            <SettingRow
              label="Include descriptions"
              description="Include description fields in generated GraphQL SDL"
            >
              <Switch
                checked={settings.descriptions}
                onChange={(v) => onUpdateSetting("descriptions", v)}
                aria-label="Include Descriptions"
              />
            </SettingRow>

            <SettingRow
              label="Apollo Federation support"
              description="Enable federation directives in output (@key, @extends, etc.)"
            >
              <Switch
                checked={settings.federation}
                onChange={(v) => onUpdateSetting("federation", v)}
                aria-label="Apollo Federation Support"
              />
            </SettingRow>

            <SettingRow
              label="Federation version"
              description="Which Apollo Federation version to target"
            >
              <Select
                size="sm"
                value={settings.federationVersion}
                onChange={(e) =>
                  onUpdateSetting("federationVersion", e.target.value)
                }
                disabled={!settings.federation}
                aria-label="Federation Version"
                options={[
                  { value: "AUTO", label: "Auto-Detect" },
                  { value: "1", label: "Federation v1" },
                  { value: "2", label: "Federation v2" },
                ]}
              />
            </SettingRow>

            <SettingRow
              label="Naming convention"
              description="How to convert field names from JSON Schema format"
            >
              <Select
                size="sm"
                value={settings.naming}
                onChange={(e) => onUpdateSetting("naming", e.target.value)}
                aria-label="Naming Convention"
                options={[
                  {
                    value: "GRAPHQL_IDIOMATIC",
                    label: "GraphQL Idiomatic (camelCase)",
                  },
                  { value: "KEEP_ORIGINAL", label: "Keep Original (snake_case)" },
                  { value: "PASCAL_CASE", label: "PascalCase" },
                ]}
              />
            </SettingRow>
          </div>
        )}

        {/* UI & DISPLAY */}
        {activeTab === "ui" && (
          <div className="settings-section">
            <h3>User interface</h3>

            <SettingRow
              label="Color theme"
              description="Choose how the editor adapts to your environment"
            >
              <SegmentedControl
                size="sm"
                options={THEME_OPTIONS}
                value={theme}
                onChange={onThemeChange}
                ariaLabel="Color theme"
              />
            </SettingRow>

            <SettingRow
              label="Font size"
              description="Editor and UI font size"
            >
              <div className="setting-slider">
                <input
                  type="range"
                  min="10"
                  max="20"
                  value={settings.fontSize}
                  onChange={(e) =>
                    onUpdateSetting("fontSize", parseInt(e.target.value, 10))
                  }
                  aria-label="Font Size"
                />
                <Badge tone="neutral">{settings.fontSize}px</Badge>
              </div>
            </SettingRow>

            <SettingRow
              label="Show composition statistics"
              description="Display type and field counts in the supergraph preview"
            >
              <Switch
                checked={settings.showStats}
                onChange={(v) => onUpdateSetting("showStats", v)}
                aria-label="Show Composition Statistics"
              />
            </SettingRow>
          </div>
        )}

        {/* FEATURES */}
        {activeTab === "features" && (
          <div className="settings-section">
            <h3>Feature configuration</h3>

            <SettingRow
              label="Auto-compose on generate"
              description="Automatically compose the supergraph when a subgraph is generated"
            >
              <Switch
                checked={settings.autoCompose}
                onChange={(v) => onUpdateSetting("autoCompose", v)}
                aria-label="Auto-Compose on Generate"
              />
            </SettingRow>

            <SettingRow
              label="Auto-format SDL"
              description="Automatically format generated GraphQL SDL"
            >
              <Switch
                checked={settings.autoFormat}
                onChange={(v) => onUpdateSetting("autoFormat", v)}
                aria-label="Auto-Format SDL"
              />
            </SettingRow>

            <SettingRow
              label="Show advanced options"
              description="Display advanced converter options in the schema editor"
            >
              <Switch
                checked={settings.showAdvancedOptions}
                onChange={(v) => onUpdateSetting("showAdvancedOptions", v)}
                aria-label="Show Advanced Options"
              />
            </SettingRow>
          </div>
        )}
      </div>

      <div className="settings-footer">
        <div className="settings-footer__left">
          <Button
            size="sm"
            variant="tertiary"
            icon={<Icon name="refresh" size={13} />}
            onClick={handleReset}
            title="Reset all settings to defaults"
          >
            Reset defaults
          </Button>
          {isDirty && <Badge tone="warning">Unsaved changes</Badge>}
        </div>
        <div className="settings-footer__actions">
          <Button size="sm" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={<Icon name="save" size={13} />}
            onClick={handleSave}
            disabled={!isDirty}
          >
            {isDirty ? "Save changes" : "Saved"}
          </Button>
        </div>
      </div>
    </div>
  );
}