// Callers must order by a unique column so page boundaries are deterministic.
export async function readAllRows(createQuery: () => any) {
  const rows: any[] = [];
  const pageSize = 1000;
  while (true) {
    const { data, error } = await createQuery().range(rows.length, rows.length + pageSize - 1);
    if (error) return { data: null, error };
    if (!data?.length) return { data: rows, error: null };
    rows.push(...data);
    // Continue until empty, including when the server's row cap is below 1,000.
  }
}
