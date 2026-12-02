// Pending operations are stored in the order they started, using a monotonic clock.
export const getPendingStats = operations => {
  const oldest = operations.values().next().value;
  return {
    pending: operations.size,
    oldestAgeMs: oldest === undefined ? 0 : Math.floor( performance.now() - oldest )
  };
};
