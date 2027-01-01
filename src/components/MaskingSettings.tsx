"use client";

import React, { useState, useCallback, useEffect, useMemo } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Shield, Plus, Pencil, Trash2, RotateCcw, Save, Lock, Info, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import {
  ALL_MASK_TYPES,
  type MaskingConfig,
  type MaskingPattern,
  type MaskingPolicySource,
  type MaskType,
  DEFAULT_MASKING_CONFIG,
  MASK_TYPE_PREVIEWS,
  getPreviewMasked,
} from "@/lib/data-masking";
import { fetchMaskingPolicy, updateMaskingPolicy } from "@/lib/masking-policy-client";

const MASKING_PRESETS = DEFAULT_MASKING_CONFIG.patterns.filter((pattern) =>
  ["email", "phone", "card", "ssn"].includes(pattern.maskType),
);

function serializePolicy(policy: MaskingConfig): string {
  return JSON.stringify(policy);
}

export function MaskingSettings() {
  const [config, setConfig] = useState<MaskingConfig>(DEFAULT_MASKING_CONFIG);
  const [savedConfig, setSavedConfig] = useState<MaskingConfig>(DEFAULT_MASKING_CONFIG);
  const [writable, setWritable] = useState<boolean>(true);
  const [source, setSource] = useState<MaskingPolicySource>("server");
  const [filePath, setFilePath] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [editingPattern, setEditingPattern] = useState<MaskingPattern | null>(null);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [isNewPattern, setIsNewPattern] = useState(false);

  // Edit dialog state
  const [editName, setEditName] = useState("");
  const [editMaskType, setEditMaskType] = useState<MaskType>("full");
  const [editColumnPatterns, setEditColumnPatterns] = useState("");
  const [editCustomMask, setEditCustomMask] = useState("");

  const applyLoadedPolicy = useCallback(
    (response: { policy: MaskingConfig; writable: boolean; source: MaskingPolicySource; filePath?: string }) => {
      setConfig(response.policy);
      setSavedConfig(response.policy);
      setWritable(response.writable);
      setSource(response.source);
      setFilePath(response.filePath);
    },
    [],
  );

  const loadPolicy = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      applyLoadedPolicy(await fetchMaskingPolicy());
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Failed to load masking policy");
    } finally {
      setLoading(false);
    }
  }, [applyLoadedPolicy]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchMaskingPolicy(controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        applyLoadedPolicy(response);
        setLoadError(null);
        setLoading(false);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setLoadError(error instanceof Error ? error.message : "Failed to load masking policy");
        setLoading(false);
      });
    return () => controller.abort();
  }, [applyLoadedPolicy]);

  const isDirty = useMemo(
    () => writable && serializePolicy(config) !== serializePolicy(savedConfig),
    [writable, config, savedConfig],
  );

  const handleSave = useCallback(async () => {
    if (!writable || saving) return;
    setSaving(true);
    try {
      const response = await updateMaskingPolicy(config);
      setConfig(response.policy);
      setSavedConfig(response.policy);
      toast.success("Masking configuration saved");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to save masking configuration");
    } finally {
      setSaving(false);
    }
  }, [config, writable, saving]);

  const handleReset = useCallback(async () => {
    if (!writable || saving) return;
    setSaving(true);
    try {
      const response = await updateMaskingPolicy(DEFAULT_MASKING_CONFIG);
      setConfig(response.policy);
      setSavedConfig(response.policy);
      toast.success("Masking configuration reset to defaults");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to reset masking configuration");
    } finally {
      setSaving(false);
    }
  }, [writable, saving]);

  const handleDiscard = useCallback(() => {
    setConfig(savedConfig);
  }, [savedConfig]);

  const toggleGlobal = useCallback((enabled: boolean) => {
    setConfig((prev) => ({ ...prev, enabled }));
  }, []);

  const togglePatternEnabled = useCallback((patternId: string, enabled: boolean) => {
    setConfig((prev) => ({
      ...prev,
      patterns: prev.patterns.map((p) => (p.id === patternId ? { ...p, enabled } : p)),
    }));
  }, []);

  const updateRoleSetting = useCallback((role: "admin" | "user", key: "canToggle" | "canReveal", value: boolean) => {
    setConfig((prev) => ({
      ...prev,
      roleSettings: {
        ...prev.roleSettings,
        [role]: { ...prev.roleSettings[role], [key]: value },
      },
    }));
  }, []);

  const openEditDialog = useCallback((pattern: MaskingPattern) => {
    setEditingPattern(pattern);
    setEditName(pattern.name);
    setEditMaskType(pattern.maskType);
    setEditColumnPatterns(pattern.columnPatterns.join("\n"));
    setEditCustomMask(pattern.customMask || "");
    setIsNewPattern(false);
    setIsDialogOpen(true);
  }, []);

  const openNewDialog = useCallback(() => {
    setEditingPattern(null);
    setEditName("");
    setEditMaskType("full");
    setEditColumnPatterns("");
    setEditCustomMask("");
    setIsNewPattern(true);
    setIsDialogOpen(true);
  }, []);

  const prefillPreset = useCallback((preset: MaskingPattern) => {
    setEditName(preset.name);
    setEditMaskType(preset.maskType);
    setEditColumnPatterns(preset.columnPatterns.join("\n"));
    setEditCustomMask(preset.customMask || "");
  }, []);

  const handleDialogSave = useCallback(() => {
    const patterns = editColumnPatterns
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);

    if (!editName.trim()) {
      toast.error("Pattern name is required");
      return;
    }
    if (patterns.length === 0) {
      toast.error("At least one column pattern is required");
      return;
    }

    if (isNewPattern) {
      const newPattern: MaskingPattern = {
        id: `custom-${Date.now()}`,
        name: editName.trim(),
        columnPatterns: patterns,
        maskType: editMaskType,
        enabled: true,
        isBuiltin: false,
        customMask: editMaskType === "custom" ? editCustomMask : undefined,
      };
      setConfig((prev) => ({
        ...prev,
        patterns: [...prev.patterns, newPattern],
      }));
    } else if (editingPattern) {
      setConfig((prev) => ({
        ...prev,
        patterns: prev.patterns.map((p) =>
          p.id === editingPattern.id
            ? {
                ...p,
                name: editName.trim(),
                maskType: editMaskType,
                columnPatterns: patterns,
                customMask: editMaskType === "custom" ? editCustomMask : undefined,
              }
            : p,
        ),
      }));
    }

    setIsDialogOpen(false);
  }, [editName, editMaskType, editColumnPatterns, editCustomMask, isNewPattern, editingPattern]);

  const deletePattern = useCallback((patternId: string) => {
    setConfig((prev) => ({
      ...prev,
      patterns: prev.patterns.filter((p) => p.id !== patternId),
    }));
  }, []);

  if (loading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-xs">
            <Shield className="h-5 w-5 text-hue-purple" />
            Data Masking Settings
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-xs text-muted-foreground">Loading masking policy…</p>
        </CardContent>
      </Card>
    );
  }

  if (loadError) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-xs">
            <Shield className="h-5 w-5 text-hue-purple" />
            Data Masking Settings
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-danger">{loadError}</p>
          <Button variant="outline" size="sm" onClick={() => void loadPolicy()}>
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-xs">
            <Shield className="h-5 w-5 text-hue-purple" />
            Data Masking Settings
            {!writable && (
              <Badge variant="secondary" className="text-[0.625rem] ml-1">
                Read-only
              </Badge>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          {/* Read-only explanation in zero-config (local) mode */}
          {!writable && (
            <output className="flex items-start gap-2.5 rounded-lg border border-hairline-strong bg-surface p-3 text-xs text-fg-secondary">
              <Info className="h-4 w-4 text-hue-purple shrink-0 mt-0.5" />
              <div className="space-y-1">
                {source === "file" ? (
                  <p>
                    Read-only policy loaded from{" "}
                    <code className="font-mono text-fg">{filePath ?? "MASKING_POLICY_PATH"}</code>. Edit the file and
                    restart Studio to update it, or enable server storage (
                    <code className="font-mono text-fg">STORAGE_PROVIDER=sqlite</code>,{" "}
                    <code className="font-mono text-fg">libredb</code>, or{" "}
                    <code className="font-mono text-fg">postgres</code>) to edit masking settings here.
                  </p>
                ) : (
                  <p>
                    Read-only built-in defaults (local storage mode has no server-side writable store). Set{" "}
                    <code className="font-mono text-fg">MASKING_POLICY_PATH</code> to a YAML or JSON policy file and
                    restart Studio, or enable server storage (
                    <code className="font-mono text-fg">STORAGE_PROVIDER=sqlite</code>,{" "}
                    <code className="font-mono text-fg">libredb</code>, or{" "}
                    <code className="font-mono text-fg">postgres</code>) to edit masking settings here.
                  </p>
                )}
              </div>
            </output>
          )}

          {/* Unsaved changes banner */}
          {isDirty && (
            <output className="flex items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-fg">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-500 shrink-0" />
                <span>Unsaved changes — click Save Config to apply this policy to all users.</span>
              </div>
              <Button variant="ghost" size="sm" className="h-6 text-xs" onClick={handleDiscard} disabled={saving}>
                Discard
              </Button>
            </output>
          )}

          {/* Global Enable */}
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs font-medium">Enable Data Masking Globally</p>
              <p className="text-xs text-muted-foreground">
                Applies to all users in this deployment. Display feature only — API responses still return full values
                to signed-in users.
              </p>
            </div>
            <Switch
              aria-label="Enable Data Masking Globally"
              checked={config.enabled}
              disabled={!writable || saving}
              onCheckedChange={toggleGlobal}
            />
          </div>

          {/* Role Permissions */}
          <div className="space-y-3">
            <h3 className="text-xs font-medium text-fg-secondary">Role Permissions</h3>
            <div className="grid gap-3 rounded-lg border border-hairline-strong p-4">
              {/* Admin Row */}
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="text-xs">
                    Admin
                  </Badge>
                </div>
                <div className="flex items-center gap-6">
                  <label
                    htmlFor="masking-admin-can-toggle"
                    className="flex items-center gap-2 text-xs text-fg-tertiary"
                  >
                    <Switch
                      id="masking-admin-can-toggle"
                      aria-label="Admin can toggle"
                      checked={config.roleSettings.admin.canToggle}
                      disabled={!writable || saving}
                      onCheckedChange={(v) => updateRoleSetting("admin", "canToggle", v)}
                    />
                    Can toggle
                  </label>
                  <label
                    htmlFor="masking-admin-can-reveal"
                    className="flex items-center gap-2 text-xs text-fg-tertiary"
                  >
                    <Switch
                      id="masking-admin-can-reveal"
                      aria-label="Admin can reveal"
                      checked={config.roleSettings.admin.canReveal}
                      disabled={!writable || saving}
                      onCheckedChange={(v) => updateRoleSetting("admin", "canReveal", v)}
                    />
                    Can reveal
                  </label>
                </div>
              </div>
              {/* User Row */}
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="text-xs">
                    User
                  </Badge>
                </div>
                <div className="flex items-center gap-6">
                  <label htmlFor="masking-user-can-toggle" className="flex items-center gap-2 text-xs text-fg-tertiary">
                    <Switch
                      id="masking-user-can-toggle"
                      aria-label="User can toggle"
                      checked={config.roleSettings.user.canToggle}
                      disabled={!writable || saving}
                      onCheckedChange={(v) => updateRoleSetting("user", "canToggle", v)}
                    />
                    Can toggle
                  </label>
                  <label htmlFor="masking-user-can-reveal" className="flex items-center gap-2 text-xs text-fg-tertiary">
                    <Switch
                      id="masking-user-can-reveal"
                      aria-label="User can reveal"
                      checked={config.roleSettings.user.canReveal}
                      disabled={!writable || saving}
                      onCheckedChange={(v) => updateRoleSetting("user", "canReveal", v)}
                    />
                    Can reveal
                  </label>
                </div>
              </div>
            </div>
          </div>

          {/* Masking Patterns */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-medium text-fg-secondary">Masking Patterns</h3>
              {writable && (
                <Button variant="outline" size="sm" className="h-7 text-xs" onClick={openNewDialog} disabled={saving}>
                  <Plus strokeWidth={1.5} className="w-3 h-3 mr-1" />
                  Add Pattern
                </Button>
              )}
            </div>
            <div className="max-h-[400px] overflow-y-auto rounded-lg border border-hairline editor-scrollbar">
              <div className="space-y-2 p-1">
                {config.patterns.map((pattern) => (
                  <div
                    key={pattern.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-hairline bg-surface p-3"
                  >
                    <div className="flex items-center gap-3 flex-1 min-w-0">
                      <Switch
                        checked={pattern.enabled}
                        disabled={!writable || saving}
                        onCheckedChange={(v) => togglePatternEnabled(pattern.id, v)}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-fg">{pattern.name}</span>
                          {pattern.isBuiltin && (
                            <Badge variant="secondary" className="text-[0.625rem] h-4 px-1">
                              builtin
                            </Badge>
                          )}
                          <Badge variant="outline" className="text-[0.625rem] h-4 px-1">
                            {pattern.maskType}
                          </Badge>
                        </div>
                        <p className="text-xs text-fg-muted font-mono truncate mt-0.5">
                          {pattern.columnPatterns.join(", ")}
                        </p>
                      </div>
                    </div>
                    {writable && (
                      <div className="flex items-center gap-1 shrink-0">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 w-7 p-0"
                          disabled={saving}
                          onClick={() => openEditDialog(pattern)}
                        >
                          <Pencil strokeWidth={1.5} className="w-3 h-3 text-fg-muted" />
                        </Button>
                        {!pattern.isBuiltin && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 w-7 p-0 text-danger hover:text-danger-bright"
                            disabled={saving}
                            onClick={() => deletePattern(pattern.id)}
                          >
                            <Trash2 strokeWidth={1.5} className="w-3 h-3" />
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Preview */}
          <div className="space-y-3">
            <h3 className="text-xs font-medium text-fg-secondary">Preview</h3>
            <div className="rounded-lg border border-hairline bg-surface p-4 space-y-2">
              {config.patterns
                .filter((p) => p.enabled)
                .slice(0, 5)
                .map((pattern) => {
                  const preview = MASK_TYPE_PREVIEWS[pattern.maskType];
                  const masked = getPreviewMasked(pattern.maskType, pattern.customMask);
                  return (
                    <div key={pattern.id} className="flex items-center gap-2 text-xs font-mono">
                      <Lock strokeWidth={1.5} className="w-3 h-3 text-hue-purple shrink-0" />
                      <span className="text-fg-muted w-24 truncate">{pattern.name}:</span>
                      <span className="text-fg-subtle line-through">{preview.sample}</span>
                      <span className="text-fg-tertiary mx-1">&rarr;</span>
                      <span className="text-hue-purple-alt">{masked}</span>
                    </div>
                  );
                })}
            </div>
          </div>

          {/* Actions — shown only when server storage allows persisting changes */}
          {writable && (
            <div className="flex items-center justify-end gap-3 pt-2 border-t border-hairline">
              <Button variant="outline" size="sm" onClick={() => void handleReset()} disabled={saving}>
                <RotateCcw className="w-3 h-3 mr-1" />
                Reset Defaults
              </Button>
              <Button size="sm" onClick={() => void handleSave()} disabled={saving || !isDirty}>
                <Save strokeWidth={1.5} className="w-3 h-3 mr-1" />
                Save Config
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Edit Pattern Dialog */}
      <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{isNewPattern ? "Add Masking Pattern" : "Edit Masking Pattern"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            {isNewPattern && (
              <div className="space-y-2">
                <p className="text-xs font-medium text-fg-secondary">Start from a preset</p>
                <div className="flex flex-wrap gap-2">
                  {MASKING_PRESETS.map((preset) => (
                    <Button
                      key={preset.id}
                      variant="outline"
                      size="sm"
                      aria-label={`Use ${preset.name} preset`}
                      onClick={() => prefillPreset(preset)}
                    >
                      {preset.name}
                    </Button>
                  ))}
                </div>
                <p className="text-xs text-fg-muted">Review and edit the column patterns before saving.</p>
              </div>
            )}
            <div className="space-y-2">
              <label htmlFor="masking-pattern-name" className="text-xs font-medium text-fg-secondary">
                Name
              </label>
              <Input
                id="masking-pattern-name"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                placeholder="Pattern name"
              />
            </div>
            <div className="space-y-2">
              <label htmlFor="masking-mask-type" className="text-xs font-medium text-fg-secondary">
                Mask Type
              </label>
              <Select value={editMaskType} onValueChange={(v) => setEditMaskType(v as MaskType)}>
                <SelectTrigger id="masking-mask-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ALL_MASK_TYPES.map((t) => (
                    <SelectItem key={t} value={t}>
                      {t} — {MASK_TYPE_PREVIEWS[t].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {editMaskType === "custom" && (
              <div className="space-y-2">
                <label htmlFor="masking-custom-mask" className="text-xs font-medium text-fg-secondary">
                  Custom Mask String
                </label>
                <Input
                  id="masking-custom-mask"
                  value={editCustomMask}
                  onChange={(e) => setEditCustomMask(e.target.value)}
                  placeholder="e.g. ***"
                />
              </div>
            )}
            <div className="space-y-2">
              <label htmlFor="masking-column-patterns" className="text-xs font-medium text-fg-secondary">
                Column Patterns (one per line)
              </label>
              <textarea
                id="masking-column-patterns"
                className="w-full h-32 bg-surface border border-hairline-strong rounded-md px-3 py-2 text-xs font-mono text-fg focus:outline-none focus:ring-1 focus:ring-hue-purple-tint/50 resize-none"
                value={editColumnPatterns}
                onChange={(e) => setEditColumnPatterns(e.target.value)}
                placeholder={"email\ne_mail\nuser_email"}
              />
              <p className="text-xs text-fg-muted">
                Each line is matched against column names (case-insensitive). Supports regex.
              </p>
            </div>
            {/* Preview */}
            <div className="rounded-lg border border-hairline bg-surface p-3">
              <p className="text-xs text-fg-muted mb-1">Preview:</p>
              <p className="text-xs font-mono text-hue-purple-alt">
                {getPreviewMasked(editMaskType, editMaskType === "custom" ? editCustomMask : undefined)}
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setIsDialogOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={handleDialogSave}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
