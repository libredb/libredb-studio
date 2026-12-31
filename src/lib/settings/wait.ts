/** The limit of what an answer about the settings waits for beside the store, so that nothing else holds it up. */
export const WAIT_MS = 2000;

/** What `asked` answers, or a rejection once `waitMs` have passed. */
export async function within<T>(asked: Promise<T>, waitMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer within ${waitMs} ms`)), waitMs);
  });
  try {
    return await Promise.race([asked, late]);
  } finally {
    clearTimeout(timer);
  }
}
