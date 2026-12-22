import { onBeforeUnmount, ref, shallowRef } from 'vue'
import { RELAY_DIAGNOSTICS_WINDOW } from '@quyan/shared'
import { getErrorMessage } from '@/utils/error-utils'

export type DiagnosticsDateRange = [Date, Date] | null
export function diagnosticsDates(range: DiagnosticsDateRange, now = new Date()) {
  const { hourMs, liveHours, maxHours } = RELAY_DIAGNOSTICS_WINDOW
  const [start, end] = range ?? [new Date(now.getTime() - liveHours * hourMs), now]
  const length = end.getTime() - start.getTime()
  if (!Number.isFinite(length) || length < 0 || length > maxHours * hourMs) return null
  return { startDate: start.toISOString(), endDate: end.toISOString() }
}

type Pagination = { page: number; pageSize: number }
export function useDiagnosticsList<Row, Filters>(
  fetch: (
    query: Filters & Pagination,
    signal: AbortSignal,
  ) => Promise<{ items: Row[]; total: number }>,
  fallback: () => string,
) {
  const records = shallowRef<Row[]>([])
  const total = ref(0)
  const page = ref(1)
  const pageSize = ref(20)
  const error = ref('')
  const loading = ref(false)
  let applied: Filters | undefined
  let controller: AbortController | undefined
  const load = async () => {
    controller?.abort()
    if (!applied) return
    controller = new AbortController()
    const { signal } = controller
    loading.value = true
    error.value = ''
    try {
      const result = await fetch({ ...applied, page: page.value, pageSize: pageSize.value }, signal)
      if (!signal.aborted) {
        records.value = result.items
        total.value = result.total
      }
    } catch (cause) {
      if (!signal.aborted) {
        records.value = []
        total.value = 0
        error.value = getErrorMessage(cause, fallback())
      }
    } finally {
      if (!signal.aborted) loading.value = false
    }
  }
  const apply = (filters: Filters | null, invalidMessage: string) => {
    if (filters === null) {
      controller?.abort()
      loading.value = false
      error.value = invalidMessage
      return
    }
    applied = filters
    page.value = 1
    void load()
  }
  const changePage = (next: number) => {
    if (page.value === next) return
    page.value = next
    void load()
  }
  const changePageSize = (next: number) => {
    if (pageSize.value === next) return
    pageSize.value = next
    page.value = 1
    void load()
  }
  onBeforeUnmount(() => controller?.abort())
  return { records, total, page, pageSize, error, loading, apply, changePage, changePageSize }
}
