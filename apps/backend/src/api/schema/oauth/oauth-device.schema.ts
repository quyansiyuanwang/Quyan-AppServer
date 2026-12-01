import { z } from "zod";

export const oauthDeviceAuthorizationSchema = z.object({
  client_id: z.string().trim().min(1).max(255),
  scope: z.string().max(2000).optional(),
  device_name: z.string().trim().min(1).max(100).optional(),
});
