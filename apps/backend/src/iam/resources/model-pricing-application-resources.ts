import { buildAcsResource, IAM_PLATFORM_ACCOUNT_ID } from "@quyan/shared";
import type { IamPrincipal } from "@quyan/shared";
import type { ResourceResolver } from "../request/resource-resolvers";

export const ownModelPricingApplicationArn = (principal: IamPrincipal, id: string) =>
  buildAcsResource({
    service: "relay",
    region: "*",
    accountId: principal.accountOwnerId,
    path: `model-pricing-application/${principal.subjectUserId}/${id}`,
  });
export const managedModelPricingApplicationArn = (id: string) =>
  buildAcsResource({
    service: "platform",
    region: "*",
    accountId: IAM_PLATFORM_ACCOUNT_ID,
    path: `model-pricing-application/${id}`,
  });
export const managedModelPricingApplicationCollectionResource: ResourceResolver = () =>
  managedModelPricingApplicationArn("collection");
export const managedModelPricingApplicationResource: ResourceResolver = ({ request }) => {
  const id = request.params.id;
  return typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id)
    ? managedModelPricingApplicationArn(id)
    : undefined;
};
