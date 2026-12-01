"use client";

import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { keyUpdateCall } from "@/components/networking";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { buildIntegrationUpdate, integrationFromKey, integrationModels, type IntegrationKey } from "./integration";

interface Props {
  integrationKey: IntegrationKey;
  accessToken: string;
  onClose: () => void;
  modelNames?: ReadonlySet<string>;
}

export function IntegrationDialog({ integrationKey, accessToken, onClose, modelNames }: Props) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [settings, setSettings] = useState(() => integrationFromKey(integrationKey, modelNames));
  const [invalid, setInvalid] = useState(false);
  const models = integrationModels(integrationKey, modelNames);
  const mutation = useMutation({
    mutationFn: async () => {
      const payload = buildIntegrationUpdate(integrationKey, settings, modelNames);
      if (!payload) return false;
      await keyUpdateCall(accessToken, payload);
      return true;
    },
    onSuccess: async (saved) => {
      if (!saved) {
        setInvalid(true);
        return;
      }
      await client.invalidateQueries({ queryKey: ["infiniteKeys"] });
      await client.invalidateQueries({ queryKey: ["keys"] });
      onClose();
    },
  });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (mutation.isPending) return;
    setInvalid(false);
    mutation.mutate();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !mutation.isPending) onClose();
      }}
    >
      <DialogContent showCloseButton={!mutation.isPending}>
        <DialogHeader>
          <DialogTitle>{t("integrations.editTitle")}</DialogTitle>
          <DialogDescription>{t("integrations.editDescription")}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={submit}>
          <div className="grid gap-2">
            <Label htmlFor="integration-application">{t("integrations.application")}</Label>
            <Input
              id="integration-application"
              required
              maxLength={200}
              value={settings.application}
              onChange={(event) => setSettings({ ...settings, application: event.target.value })}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="integration-environment">{t("integrations.environment")}</Label>
            <Input
              id="integration-environment"
              maxLength={200}
              value={settings.environment}
              onChange={(event) => setSettings({ ...settings, environment: event.target.value })}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="integration-default">{t("integrations.defaultModel")}</Label>
            <select
              id="integration-default"
              className="h-10 w-full rounded-md border bg-background px-3 text-sm"
              value={settings.defaultModel}
              onChange={(event) => setSettings({ ...settings, defaultModel: event.target.value })}
            >
              <option value="">{t("integrations.notSet")}</option>
              {models.map((model) => (
                <option key={model} value={model}>
                  {model}
                </option>
              ))}
            </select>
            <p className="text-sm text-muted-foreground">{t("integrations.defaultHint")}</p>
          </div>
          {(invalid || mutation.isError) && (
            <p role="alert" className="text-sm text-destructive">
              {t(invalid ? "integrations.invalid" : "integrations.saveError")}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={mutation.isPending} onClick={onClose}>
              {t("integrations.cancel")}
            </Button>
            <Button type="submit" disabled={mutation.isPending}>
              {t(mutation.isPending ? "integrations.saving" : "integrations.save")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
