export const createResizeQueue = () => {
  let tail = Promise.resolve();
  const run = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = tail.then(operation);
    tail = result.then(() => {}, () => {});
    return result;
  };
  return { run, idle: () => tail };
};

export const resizeWithRollback = async (size: [number, number], apply: () => Promise<void>, restore: () => Promise<void>) => {
  try {
    await apply();
  } catch (cause) {
    try {
      await restore();
    } catch (restoreError) {
      throw new Error(`could not draw at ${size.join(" x ")} or restore the previous image.`, { cause: restoreError });
    }
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`could not draw at ${size.join(" x ")}. Restored the previous size. ${reason}`, { cause });
  }
};
