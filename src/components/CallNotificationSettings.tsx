import { useEffect, useState } from "react";

import { callPushSupport, currentSubscription, disableCallPush, enableCallPush, sendTestCallPush } from "@/lib/call-push";
import { t } from "@/lib/i18n";
import { SettingRow, SettingsGroup, SettingsRows, Switch } from "./SettingsPrimitives";

/** Rings that reach this device when the app is closed (Web Push). The hint says why a switch cannot be turned on. */
export function CallNotificationSettings() {
  const support = callPushSupport();
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const denied = support === "ok" && typeof Notification !== "undefined" && Notification.permission === "denied";

  useEffect(() => {
    if (support !== "ok") return;
    let alive = true;
    currentSubscription().then((subscription) => alive && setOn(subscription !== null)).catch(() => undefined);
    return () => { alive = false; };
  }, [support]);

  const toggle = async () => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      if (on) {
        await disableCallPush();
        setOn(false);
      } else if ((await enableCallPush()) === "on") {
        setOn(true);
      } else {
        setNote(t("settings.calls.notify.denied"));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const result = await sendTestCallPush();
      setNote(result.sent > 0 ? t("settings.calls.notify.tested", { count: result.sent }) : t("settings.calls.notify.testNone"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const hint = support === "needs-home-screen" ? t("settings.calls.notify.homeScreen")
    : support === "unsupported" ? t("settings.calls.notify.unsupported")
    : denied ? t("settings.calls.notify.blocked") : null;
  const message = error ? <span role="alert" className="text-danger">{error}</span> : note ? <span role="status">{note}</span> : undefined;

  return (
    <SettingsGroup label={t("settings.calls.notify.title")} block="call-notifications" description={t("settings.calls.notify.description")}>
      <SettingsRows>
        <SettingRow title={t("settings.calls.notify.allow")} subtitle={hint ?? undefined} message={message}>
          <Switch checked={on} disabled={busy || support !== "ok" || denied} aria-label={t("settings.calls.notify.allow")} onClick={() => void toggle()} />
        </SettingRow>
        <SettingRow title={t("settings.calls.notify.test")} subtitle={t("settings.calls.notify.testLine")}>
          <button type="button" className="ui-button ui-button-md rounded-full" disabled={busy || !on} onClick={() => void test()}>{t("settings.calls.notify.testButton")}</button>
        </SettingRow>
      </SettingsRows>
    </SettingsGroup>
  );
}
