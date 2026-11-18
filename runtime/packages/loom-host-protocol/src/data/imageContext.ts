import { z } from "zod"

/** 解析结果是会话数据；原图仍由附件存储保存，恢复上下文时只使用成功描述。 */
export const ImageContextDataSchema = z.object({
  version: z.literal(1),
  status: z.enum(["parsed", "failed", "cancelled"]),
  text: z.string(),
  errorCode: z.string().optional(),
})
export type ImageContextData = z.infer<typeof ImageContextDataSchema>
