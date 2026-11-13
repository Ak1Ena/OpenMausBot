import { useEffect, useState } from "react";

import { t } from "@/lib/i18n";
import { api, useStore } from "@/state/store";
import type { CallPolicy } from "../../shared/wire";
import { Select } from "./Select";
import { SettingRow, SettingsGroup, SettingsRows, Switch } from "./SettingsPrimitives";

const HOUR_CHOICES = [1, 2, 3, 5, 10];
const DAY_CHOICES = [3, 6, 10, 20, 50];
const TIME = "rounded-lg border border-hairline bg-inset px-2 py-1 text-[13px] text-ink";
const withChoice = (choices: number[], current: number) => [...new Set([...choices, current])].sort((a, b) => a - b);

/** Which bots may ring the person (GET and PUT /api/calls/policy). Every bot starts off. */
export function CallPolicySettings() {
  const { state } = useStore();
  const [policy, setPolicy] = useState<CallPolicy | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bots = state.bots;

  useEffect(() => {
    let alive = true;
    api<CallPolicy>("/api/calls/policy").then((body) => alive && setPolicy(body)).catch((cause) => alive && setError(cause instanceof Error ? cause.message : String(cause)));
    return () => { alive = false; };
  }, []);

  const save = async (patch: Partial<CallPolicy>) => {
    if (!policy) return;
    const next = { ...policy, ...patch };
    setSaving(true);
    setError(null);
    try {
      setPolicy(await api<CallPolicy>("/api/calls/policy", { method: "PUT", body: JSON.stringify(next) }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  const allowed = new Set(policy?.allowedBotIds ?? []);
  const toggle = (id: string, on: boolean) => {
    const next = new Set(allowed);
    if (on) next.add(id);
    else next.delete(id);
    void save({ allowedBotIds: [...next] });
  };
  const quiet = policy?.quietHours;
  const disabled = saving || !policy;

  return (
    <SettingsGroup label={t("settings.calls.title")} block="bot-calls" description={t("settings.calls.description")}
      footnote={error ? <span role="alert" className="text-danger">{error}</span> : undefined}>
      <SettingsRows>
        {bots.length === 0 && <SettingRow title={t("settings.calls.noBots")}>{null}</SettingRow>}
        {bots.map((bot) => (
          <SettingRow key={bot.id} title={bot.name} subtitle={allowed.has(bot.id) ? t("settings.calls.allowed") : t("settings.calls.denied")}>
            <Switch checked={allowed.has(bot.id)} disabled={disabled} aria-label={t("settings.calls.allowBot", { name: bot.name })} onClick={() => toggle(bot.id, !allowed.has(bot.id))} />
          </SettingRow>
        ))}
        {quiet && (
          <>
            <SettingRow title={t("settings.calls.quiet")} subtitle={t("settings.calls.quietLine")}>
              <Switch checked={quiet.enabled} disabled={disabled} aria-label={t("settings.calls.quiet")} onClick={() => void save({ quietHours: { ...quiet, enabled: !quiet.enabled } })} />
            </SettingRow>
            {quiet.enabled && (
              <>
                <SettingRow title={t("settings.calls.quietWindow")}>
                  <input type="time" className={TIME} value={quiet.from} disabled={disabled} aria-label={t("settings.calls.quietFrom")}
                    onChange={(event) => event.target.value && void save({ quietHours: { ...quiet, from: event.target.value } })} />
                  <input type="time" className={TIME} value={quiet.to} disabled={disabled} aria-label={t("settings.calls.quietTo")}
                    onChange={(event) => event.target.value && void save({ quietHours: { ...quiet, to: event.target.value } })} />
                </SettingRow>
                <SettingRow title={t("settings.calls.urgent")} subtitle={t("settings.calls.urgentLine")}>
                  <Switch checked={quiet.urgentOverride} disabled={disabled} aria-label={t("settings.calls.urgent")} onClick={() => void save({ quietHours: { ...quiet, urgentOverride: !quiet.urgentOverride } })} />
                </SettingRow>
              </>
            )}
          </>
        )}
        {policy && (
          <>
            <SettingRow title={t("settings.calls.perHour")}>
              <Select size="sm" value={policy.maxPerBotPerHour} disabled={disabled} aria-label={t("settings.calls.perHour")} onChange={(event) => void save({ maxPerBotPerHour: Number(event.target.value) })}>
                {withChoice(HOUR_CHOICES, policy.maxPerBotPerHour).map((n) => <option key={n} value={n}>{n}</option>)}
              </Select>
            </SettingRow>
            <SettingRow title={t("settings.calls.perDay")}>
              <Select size="sm" value={policy.maxPerDay} disabled={disabled} aria-label={t("settings.calls.perDay")} onChange={(event) => void save({ maxPerDay: Number(event.target.value) })}>
                {withChoice(DAY_CHOICES, policy.maxPerDay).map((n) => <option key={n} value={n}>{n}</option>)}
              </Select>
            </SettingRow>
          </>
        )}
      </SettingsRows>
    </SettingsGroup>
  );
}
