import { Project } from "ts-morph";
import { describe, expect, it } from "vitest";
import { Permission, getIamActionDefinition } from "@quyan/shared";
import { collectIamRoutes } from "../../../scripts/iam/route-inventory";

const project = new Project({ skipAddingFilesFromTsConfig: true });
const source = project.addSourceFileAtPath("src/api/controllers/v1/relay/model-pricing-application.controller.ts");
const routes = collectIamRoutes([source], process.cwd());

describe("pricing application HTTP authorization contract", () => {
  it.each([
    ["createModelPricingApplication", "quyan:relay:CreateMyModelPricingApplication", Permission.RELAY_CHANNEL_SUBMIT],
    ["listMyModelPricingApplications", "quyan:relay:ListMyModelPricingApplications", Permission.RELAY_CHANNEL_SUBMIT],
    ["listModelPricingApplications", "quyan:model_pricing:ListApplications", Permission.MODEL_PRICING_READ],
    ["reviewModelPricingApplication", "quyan:model_pricing:ReviewApplication", Permission.MODEL_PRICING_UPDATE],
  ])("binds %s to a fixed server action and legacy capability", (method, action, permission) => {
    expect(routes.find((route) => route.method === method)).toMatchObject({
      security: ["jwt"],
      coverage: "explicit",
      actions: [action],
      issues: [],
    });
    expect(getIamActionDefinition(action)).toMatchObject({ legacyPermission: permission });
  });

  it("requires replay protection on writes and a step-up challenge on review", () => {
    const controller = source.getClassOrThrow("ModelPricingApplicationController");
    for (const name of ["createModelPricingApplication", "reviewModelPricingApplication"]) {
      const middleware = controller
        .getMethodOrThrow(name)
        .getDecorators()
        .filter((decorator) => decorator.getName() === "Middlewares")
        .flatMap((decorator) => decorator.getArguments().map((argument) => argument.getText()));
      expect(middleware).toContain("replayProtectionMiddleware");
      if (name === "reviewModelPricingApplication") {
        expect(middleware).toContain('twoFactorChallengeMiddleware({ purpose: "stepup", method: "code" })');
        expect(controller.getMethodOrThrow(name).getDecorator("TwoFactorChallengeProtected")).toBeDefined();
      }
    }
  });
});
