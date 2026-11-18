// Keep the credential-owning leader available to its parent until every
// registered child/resource cleanup has positively completed.
export async function confirmAuthRevocationCleanup(options: {
  cleanup: () => Promise<void>
  deadlineMs?: number
}): Promise<'confirmed' | 'failed'> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      Promise.resolve().then(options.cleanup),
      new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Authentication cleanup timed out')), options.deadlineMs ?? 4000) }),
    ])
    return 'confirmed'
  } catch { return 'failed' }
  finally { if (timer) clearTimeout(timer) }
}
