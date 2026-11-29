import type { ModelPricingItemDto } from "./relay-config.dto";

export type ModelPricingApplicationStatus = "pending" | "approved" | "rejected";

export interface CreateModelPricingApplicationRequest {
  pricing: ModelPricingItemDto;
  description?: string;
}

export interface ReviewModelPricingApplicationRequest {
  action: "approve" | "reject";
  pricing?: ModelPricingItemDto;
  reason?: string;
}

export interface ModelPricingApplicationDto {
  id: string;
  submittedByUserId: string;
  proposedPricing: ModelPricingItemDto;
  finalPricing?: ModelPricingItemDto;
  description?: string;
  reviewStatus: ModelPricingApplicationStatus;
  reviewedByUserId?: string;
  reviewedAt?: Date;
  reviewReason?: string;
  modelPricingId?: string;
  createTime: Date;
  updateTime: Date;
}

export interface ModelPricingApplicationListResponse {
  items: ModelPricingApplicationDto[];
  page: number;
  pageSize: number;
  total: number;
}
