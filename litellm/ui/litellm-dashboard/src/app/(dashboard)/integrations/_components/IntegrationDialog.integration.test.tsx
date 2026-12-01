import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders, screen, fireEvent, waitFor } from "../../../../../tests/test-utils";
import i18n from "@/i18n/i18n";
import { IntegrationDialog } from "./IntegrationDialog";

const { update } = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock("@/components/networking", () => ({ keyUpdateCall: update }));
const integrationKey = {
  token: "hash",
  key_alias: "project-live",
  models: ["model-a"],
  metadata: { application: "Original", purpose: "production", external_id: 42 },
};

beforeEach(async () => {
  update.mockReset();
  await i18n.changeLanguage("en");
});

describe("saving a project connection", () => {
  it("sends the edited association and model while preserving unrelated metadata", async () => {
    update.mockResolvedValue({});
    const onClose = vi.fn();
    renderWithProviders(<IntegrationDialog integrationKey={integrationKey} accessToken="session" onClose={onClose} />);
    fireEvent.change(screen.getByLabelText("Project"), { target: { value: "Updated project" } });
    fireEvent.click(screen.getByRole("button", { name: "Save connection" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith("session", {
        key: "hash",
        metadata: {
          application: "Updated project",
          purpose: "production",
          external_id: 42,
          default_model: "model-a",
        },
      }),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });
  it("keeps the form open and reports a server rejection", async () => {
    update.mockRejectedValue(new Error("denied"));
    const onClose = vi.fn();
    renderWithProviders(<IntegrationDialog integrationKey={integrationKey} accessToken="session" onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Save connection" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save the connection");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Save connection" })).toBeEnabled();
  });
});
