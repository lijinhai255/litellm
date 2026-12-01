"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { parseAsString, useQueryState } from "nuqs";
import { useTranslation } from "react-i18next";
import { Folder, RefreshCw } from "lucide-react";
import { useInfiniteKeys } from "@/app/(dashboard)/hooks/keys/useKeys";
import { useAllProxyModels } from "@/app/(dashboard)/hooks/models/useModels";
import useAuthorized from "@/app/(dashboard)/hooks/useAuthorized";
import { getGatewayBaseUrl } from "@/components/networking";
import { Page, PageContent } from "@/components/shared/Page";
import { PageHeader, PageHeaderTitle, PageHeaderDescription, PageHeaderControls } from "@/components/shared/PageHeader";
import CopyButton from "@/components/shared/CopyButton";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { isProxyAdminRole, isProxyAdminTierRole } from "@/utils/roles";
import { uiHref } from "@/utils/uiHref";
import {
  integrationFromKey,
  integrationModels,
  integrationSnippet,
  matchesIntegration,
  keyStatus,
  type IntegrationKey,
} from "./integration";
import { IntegrationDialog } from "./IntegrationDialog";

const columnFields = [
  "application",
  "environment",
  "keyAlias",
  "models",
  "defaultModel",
  "budget",
  "status",
  "actions",
] as const;
const moneyOptions = {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
} as const;

function IntegrationList({ accessToken, canEdit }: { accessToken: string; canEdit: boolean }) {
  const { t, i18n } = useTranslation();
  const query = useInfiniteKeys(100);
  const catalog = useAllProxyModels();
  const modelNames = new Set(catalog.data?.data.map((model) => model.id) ?? []);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const [search, setSearch] = useQueryState("search", parseAsString.withDefault(""));
  const [editing, setEditing] = useState<IntegrationKey | null>(null);
  const [example, setExample] = useState<string | null>(null);
  const keys = query.data?.pages.flatMap((page) => page.keys) ?? [];
  const rows = keys.filter((key) => matchesIntegration(key, search));
  const total = query.data?.pages[0]?.total_count ?? 0;
  const money = (value: number) => new Intl.NumberFormat(i18n.language, moneyOptions).format(value);

  return (
    <Page>
      <PageHeader>
        <PageHeaderTitle>
          <Folder />
          {t("integrations.title")}
        </PageHeaderTitle>
        <PageHeaderDescription>{t("integrations.description")}</PageHeaderDescription>
        <PageHeaderControls>
          <Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>
            <RefreshCw className="size-4" />
            {t("integrations.refresh")}
          </Button>
          {canEdit && (
            <Button render={<Link href={uiHref("api-keys?create=true")} />}>{t("integrations.createKey")}</Button>
          )}
        </PageHeaderControls>
      </PageHeader>
      <PageContent className="gap-4">
        <p className="rounded-lg border bg-muted/30 p-4 text-sm text-muted-foreground">{t("integrations.notice")}</p>
        <div className="grid max-w-md gap-2">
          <Label htmlFor="integration-search">{t("integrations.search")}</Label>
          <Input id="integration-search" value={search} onChange={(event) => void setSearch(event.target.value)} />
        </div>
        <p className="text-sm text-muted-foreground" role="status">
          {t("integrations.loaded", { loaded: keys.length, total })}
        </p>
        {query.isError && (
          <div role="alert" className="rounded-lg border border-destructive p-4 text-destructive">
            {t("integrations.loadError")}
          </div>
        )}
        {query.isPending ? (
          <p role="status">{t("integrations.loading")}</p>
        ) : (
          <div
            role="region"
            aria-label={t("integrations.table")}
            tabIndex={0}
            className="max-w-full overflow-auto rounded-lg border"
          >
            <table className="w-full min-w-[1000px] text-left text-sm">
              <caption className="sr-only">{t("integrations.table")}</caption>
              <thead className="sticky top-0 bg-muted text-muted-foreground">
                <tr>
                  {columnFields.map((field) => (
                    <th key={field} scope="col" className="px-4 py-3 font-medium">
                      {t(`integrations.${field}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((key) => {
                  const settings = integrationFromKey(key, modelNames);
                  const models = integrationModels(key, modelNames);
                  const status = keyStatus(key, now);
                  const canShowExample = Boolean(settings.defaultModel && models.includes(settings.defaultModel));
                  return (
                    <tr key={key.token} className="border-t align-top">
                      <th
                        scope="row"
                        className="sticky left-0 max-w-52 bg-background px-4 py-4 font-medium break-words"
                      >
                        {settings.application || t("integrations.unassigned")}
                      </th>
                      <td className="px-4 py-4">{settings.environment || t("integrations.notSet")}</td>
                      <td className="max-w-48 px-4 py-4 break-words">
                        {key.key_alias || t("integrations.unnamedKey")}
                      </td>
                      <td className="max-w-64 px-4 py-4">
                        <div className="flex flex-wrap gap-1">
                          {key.models.length
                            ? key.models.map((model) => (
                                <Badge key={model} variant="outline" className="max-w-full break-all whitespace-normal">
                                  {model}
                                </Badge>
                              ))
                            : t("integrations.inherited")}
                        </div>
                      </td>
                      <td className="max-w-56 px-4 py-4 break-all">
                        {settings.defaultModel || t("integrations.notSet")}
                      </td>
                      <td className="px-4 py-4 whitespace-nowrap">
                        <p>
                          {money(key.spend ?? 0)} /{" "}
                          {key.max_budget == null ? t("integrations.noLimit") : money(key.max_budget)}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {key.budget_duration || t("integrations.noReset")}
                        </p>
                      </td>
                      <td className="px-4 py-4">
                        <Badge variant={status === "active" ? "secondary" : "outline"}>
                          {t(`integrations.${status}`)}
                        </Badge>
                        <p className="mt-2 text-xs text-muted-foreground">
                          {key.last_active
                            ? t("integrations.lastActive", {
                                date: new Date(key.last_active).toLocaleString(i18n.language),
                              })
                            : t("integrations.noActivity")}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-col items-start gap-1">
                          {canEdit && (
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={t("integrations.editFor", { name: key.key_alias })}
                              onClick={() => setEditing(key)}
                            >
                              {t("integrations.edit")}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={!canShowExample}
                            aria-label={t("integrations.configFor", { name: key.key_alias })}
                            onClick={() => {
                              const base = new URL(getGatewayBaseUrl() || "/", window.location.origin).href;
                              setExample(integrationSnippet(base, settings.defaultModel));
                            }}
                          >
                            {t("integrations.configuration")}
                          </Button>
                          <Link className="px-3 py-1 text-sm underline underline-offset-4" href={uiHref("api-keys")}>
                            {t("integrations.manageKey")}
                          </Link>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={8} className="p-8 text-center text-muted-foreground">
                      {t(search ? "integrations.noMatch" : "integrations.empty")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
        {query.hasNextPage && (
          <Button variant="outline" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
            {t(query.isFetchingNextPage ? "integrations.loading" : "integrations.loadMore")}
          </Button>
        )}
        <p className="text-sm text-muted-foreground">{t("integrations.permissionNote")}</p>
      </PageContent>
      {editing && (
        <IntegrationDialog
          integrationKey={editing}
          modelNames={modelNames}
          accessToken={accessToken}
          onClose={() => setEditing(null)}
        />
      )}
      <Dialog
        open={example !== null}
        onOpenChange={(open) => {
          if (!open) setExample(null);
        }}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("integrations.configuration")}</DialogTitle>
            <DialogDescription>{t("integrations.configurationHint")}</DialogDescription>
          </DialogHeader>
          <div className="flex justify-end">
            <CopyButton value={example ?? ""} label={t("integrations.copy")} />
          </div>
          <pre className="max-h-[60vh] overflow-auto rounded-lg bg-muted p-4 text-xs">
            <code>{example}</code>
          </pre>
        </DialogContent>
      </Dialog>
    </Page>
  );
}

export function IntegrationsPage() {
  const { t } = useTranslation();
  const auth = useAuthorized();
  useEffect(() => {
    document.title = t("integrations.pageTitle");
  }, [t]);
  if (auth.isLoading)
    return (
      <p role="status" className="p-6">
        {t("integrations.loading")}
      </p>
    );
  if (!auth.isAuthorized || !auth.accessToken || !isProxyAdminTierRole(auth.userRole)) {
    return (
      <p role="alert" className="p-6">
        {t("integrations.denied")}
      </p>
    );
  }
  return (
    <IntegrationList accessToken={auth.accessToken} canEdit={isProxyAdminRole(auth.userRole) && !auth.isViewOnly} />
  );
}
