import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen, fireEvent } from "../../../../../tests/test-utils";
import i18n from "@/i18n/i18n";
import zh from "@/i18n/locales/zh-CN.json";
import { IntegrationsPage } from "./IntegrationsPage";

const { auth, listKeys, query } = vi.hoisted(() => ({
  auth: vi.fn(),
  listKeys: vi.fn(),
  query: {
    data: {
      pages: [
        {
          keys: [
            {
              token: "private-key-hash",
              key_alias: "example-production",
              models: ["model-a"],
              team_models: [],
              metadata: { application: "Example", purpose: "production" },
              spend: 0,
              max_budget: 0,
              last_active: null,
              blocked: false,
              expires: null,
              budget_duration: null,
            },
          ],
          total_count: 1,
        },
      ],
    },
    isPending: false,
    isError: false,
    isFetching: false,
    hasNextPage: false,
    refetch: vi.fn(),
  },
}));
vi.mock("@/app/(dashboard)/hooks/useAuthorized", () => ({ default: auth }));
vi.mock("@/app/(dashboard)/hooks/keys/useKeys", () => ({ useInfiniteKeys: listKeys }));
vi.mock("@/components/networking", () => ({
  getProxyBaseUrl: () => "https://management.example",
  getGatewayBaseUrl: () => "https://inference.example",
}));
vi.mock("@/app/(dashboard)/hooks/models/useModels", () => ({
  useAllProxyModels: () => ({ data: { data: [{ id: "model-a" }] } }),
}));
vi.mock("./IntegrationDialog", () => ({ IntegrationDialog: () => null }));

beforeEach(async () => {
  const session = {
    isLoading: false,
    isAuthorized: true,
    accessToken: "session",
    userRole: "Admin",
    isViewOnly: false,
  };
  auth.mockReturnValue(session);
  listKeys.mockReturnValue(query);
  i18n.addResourceBundle("zh-CN", "translation", zh);
  await i18n.changeLanguage("en");
});

describe("project integration page", () => {
  it("shows existing metadata, model names and zero budgets without exposing key identifiers", () => {
    renderWithProviders(<IntegrationsPage />);
    expect(screen.getByRole("rowheader", { name: "Example" })).toBeInTheDocument();
    expect(screen.getAllByText("model-a")).toHaveLength(2);
    expect(screen.getByText("$0.00 / $0.00")).toBeInTheDocument();
    expect(screen.queryByText("private-key-hash")).not.toBeInTheDocument();
  });
  it("generates connection instructions for the inference service", async () => {
    renderWithProviders(<IntegrationsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Connection configuration for example-production" }));
    expect(await screen.findByText(/base_url="https:\/\/inference.example\/v1"/)).toBeInTheDocument();
  });
  it("filters loaded rows by model and clears the result when there is no match", () => {
    renderWithProviders(<IntegrationsPage />);
    fireEvent.change(screen.getByLabelText("Filter loaded projects, key aliases and models"), {
      target: { value: "missing" },
    });
    expect(screen.queryByRole("rowheader", { name: "Example" })).not.toBeInTheDocument();
    expect(screen.getByText("No matching loaded keys. Load more keys or change the filter.")).toBeInTheDocument();
  });
  it("does not offer editing or creation to a read-only administrator", () => {
    const session = {
      isLoading: false,
      isAuthorized: true,
      accessToken: "session",
      userRole: "Admin Viewer",
      isViewOnly: true,
    };
    auth.mockReturnValue(session);
    renderWithProviders(<IntegrationsPage />);
    expect(screen.queryByRole("button", { name: "Edit connection for example-production" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Create application key" })).not.toBeInTheDocument();
    expect(screen.getByRole("rowheader", { name: "Example" })).toBeInTheDocument();
  });
  it("does not request keys for an unauthorized role", () => {
    listKeys.mockClear();
    const session = {
      isLoading: false,
      isAuthorized: true,
      accessToken: "session",
      userRole: "Internal User",
      isViewOnly: false,
    };
    auth.mockReturnValue(session);
    renderWithProviders(<IntegrationsPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("available to proxy administrators");
    expect(listKeys).not.toHaveBeenCalled();
  });
  it("renders the Chinese page, controls and key status through the registered resources", async () => {
    await i18n.changeLanguage("zh-CN");
    renderWithProviders(<IntegrationsPage />);
    expect(screen.getByText("项目接入")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "编辑 example-production 的接入" })).toBeInTheDocument();
    expect(screen.getByText("Key 有效")).toBeInTheDocument();
  });
});
