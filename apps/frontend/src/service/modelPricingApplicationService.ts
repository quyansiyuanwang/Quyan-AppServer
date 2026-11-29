import { cacheObject } from '@/utils/common'
import { useRequestStore } from '@/stores/request'
import { createModelPricingApplicationControllerApi } from '@/client/services/model-pricing-application-controller.gen'
import type {
  CreateModelPricingApplicationRequest,
  ReviewModelPricingApplicationRequest,
  ModelPricingApplicationStatus,
} from '@/client/types.gen'

const api = cacheObject(() =>
  createModelPricingApplicationControllerApi(useRequestStore().getAxios()),
)
class ModelPricingApplicationService {
  private static instance: ModelPricingApplicationService
  static getInstance() {
    return (this.instance ??= new ModelPricingApplicationService())
  }
  async create(body: CreateModelPricingApplicationRequest) {
    return (await api.createModelPricingApplication({ body })).data
  }
  async list(
    mine: boolean,
    query: { page: number; pageSize: number; reviewStatus?: ModelPricingApplicationStatus },
  ) {
    return (
      await (mine
        ? api.listMyModelPricingApplications({ params: query })
        : api.listModelPricingApplications({ params: query }))
    ).data
  }
  async review(id: string, body: ReviewModelPricingApplicationRequest) {
    return (await api.reviewModelPricingApplication({ path: { id }, body })).data
  }
}
export const modelPricingApplicationService = ModelPricingApplicationService.getInstance()
