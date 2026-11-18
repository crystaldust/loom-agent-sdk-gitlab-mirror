/**
 * 「隧道失败类」的共享判定构件 —— truncation / gateway / empty 三类（将来更多）共用。
 *
 * 每一类都有同一副形状：一个 SSE error 帧的 `error.type` 常量 + 一个进程内实例判定 +
 * 一个 SDK 侧回读。前两者各类自己定义（错误载体不同：截断 / 零内容是自有 Error 子类，
 * 网关是带 rpcCode 的 LlmTunnelRpcError），**第三者三份逐字相同**，故收在这里一处。
 *
 * 为什么必须一处：SDK 侧回读要同时认三种包装形态，而这三条判据全都钉在 SDK 的实现细节上
 * （APIError 把错误体 JSON 折进 message、APIConnectionError 挂 cause、cause 只嵌一层）。
 * 散成三份的实际后果是它们各自漂移——三份注释此前已经分别写着「两条 / 两种 / 三条包装
 * 形态」，而代码是同一份逻辑。SDK 升级动了任一条时，一处改完三类同时生效。
 */

/**
 * 某个失败类的「SDK 侧回读」判定（claude.ts 用）。三种包装形态都要认，否则只有一部分
 * 路径能走对恢复分支：
 * - 首帧**后**失败：错误经 SSE error 帧 → SDK 抛 APIError，实例身份已丢，只剩 message 里
 *   的 `"type":"<errorType>"` 片段；
 * - 首帧**前**失败 / 非流式路：tunnelFetch 原样上抛 → SDK 包 APIConnectionError 并挂 cause。
 *
 * ⚠️ 共同的 SDK 侧脆点（client.js:245）：连接类失败先过
 * `isAbortError(e) || /timed? ?out/i.test(String(e) + String(e.cause))`，命中就抛
 * `new APIConnectionTimeoutError()` —— 不带 cause 也不带原 message，三条判据同时落空。
 * 故各失败类的错误文案不得含 timeout 字样，**含服务端可控取值拼进文案的那部分**
 * （见 emptyStream.formatEmptyStreamDiagnostics 的 scrub）。
 *
 * ⚠️ 形状是「三参数纯函数」而不是「返回闭包的工厂」，各失败类必须继续用 **函数声明** 包一层
 * （`export function isXApiError(e) { return matchesTunnelApiError(TYPE, isX, e) }`）：本目录处在
 * 多条 import 环里（tunnelFetch ↔ api/client 等），`export const isXApiError = factory(...)` 会把
 * 一个原本被提升、跨环随时可调的绑定换成模块求值期才写入的 TDZ 绑定，环里先跑到的那一侧拿到
 * 的就是「Cannot access before initialization」——实测会连锁打红 160 个用例。别为了少一层包装改回去。
 */
export function matchesTunnelApiError(
  errorType: string,
  isInstance: (e: unknown) => boolean,
  e: unknown,
): boolean {
  if (isInstance(e)) return true
  if (isInstance((e as { cause?: unknown } | null)?.cause)) return true
  const msg = (e as { message?: unknown } | null)?.message
  return typeof msg === 'string' && msg.includes(`"type":"${errorType}"`)
}
