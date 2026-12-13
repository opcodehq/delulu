import { RegistryContext } from "@effect/atom-react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { GoogleBusinessSettingsDisplay } from "@/features/publishing/editor/sidebar/google-business-settings";
import { useStore } from "@/features/publishing/store";
import { appRegistry } from "@/shell/state/resources";

const providerId = "connection_gbp";
const setSettings = (settings: Record<string, unknown>) =>
  useStore.getState().setProviderSettings(providerId, {
    socialProviderId: providerId,
    type: "GOOGLE_BUSINESS",
    settings: settings as never,
  });
const renderSettings = () =>
  render(
    <RegistryContext.Provider value={appRegistry}>
      <GoogleBusinessSettingsDisplay providerId={providerId} />
    </RegistryContext.Provider>
  );
const stored = () => useStore.getState().providerSettings[providerId]?.settings;

beforeEach(() => useStore.getState().reset());
afterEach(cleanup);

it("shows offer details instead of a button for offers", () => {
  setSettings({ topicType: "OFFER" });
  renderSettings();
  expect(screen.getByLabelText("Offer title")).toBeTruthy();
  expect(screen.getByLabelText("Starts")).toBeTruthy();
  expect(screen.getByLabelText("Ends")).toBeTruthy();
  expect(screen.getByLabelText("Coupon code")).toBeTruthy();
  expect(screen.getByLabelText("Redeem link")).toBeTruthy();
  expect(screen.getByLabelText("Terms and conditions")).toBeTruthy();
  expect(screen.queryByLabelText("Button")).toBeNull();
});

it("asks for a button link except for Call", () => {
  setSettings({ topicType: "STANDARD", callToActionType: "BOOK" });
  const view = renderSettings();
  expect(screen.getByLabelText("Button link")).toBeTruthy();
  expect(screen.queryByLabelText("Starts")).toBeNull();
  view.unmount();
  setSettings({ topicType: "STANDARD", callToActionType: "CALL" });
  renderSettings();
  expect(screen.queryByLabelText("Button link")).toBeNull();
});

it("stores entered event values and unsets cleared inputs", () => {
  setSettings({ topicType: "EVENT" });
  renderSettings();
  fireEvent.change(screen.getByLabelText("Event title"), {
    target: { value: "Tasting night" },
  });
  fireEvent.change(screen.getByLabelText("Starts"), {
    target: { value: "2027-03-05T18:30" },
  });
  expect(stored()).toEqual({
    topicType: "EVENT",
    eventTitle: "Tasting night",
    eventStart: "2027-03-05T18:30",
  });
  fireEvent.change(screen.getByLabelText("Event title"), {
    target: { value: "" },
  });
  expect(stored()).toEqual({
    topicType: "EVENT",
    eventStart: "2027-03-05T18:30",
  });
});
