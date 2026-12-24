export const BED_WARD_FILTER_OPTIONS = [
  { value: 'ALL', label: 'All Wards' },
  { value: 'ICU', label: 'ICU' },
  { value: 'HDU', label: 'HDU' },
  { value: 'GENERAL', label: 'General' },
]

export const BED_STATUS_FILTER_PILLS = [
  { value: 'ALL', label: 'All' },
  { value: 'AVAILABLE', label: 'Available' },
  { value: 'OCCUPIED', label: 'Occupied' },
  { value: 'HELD', label: 'Reserved' },
  { value: 'PENDING_CHECK', label: 'Awaiting Check' },
  { value: 'CLEANING', label: 'Cleaning / Maintenance' },
]

export function filterBeds(
  beds,
  { wardFilter = 'ALL', statusFilter = 'ALL', searchQuery = '' } = {}
) {
  if (!Array.isArray(beds)) {
    return []
  }

  const needle =
    typeof searchQuery === 'string' ? searchQuery.trim().toLowerCase() : ''

  return beds.filter((bed) => {
    if (!bed) {
      return false
    }
    if (wardFilter !== 'ALL' && bed.wardType !== wardFilter) {
      return false
    }
    if (statusFilter !== 'ALL' && bed.status !== statusFilter) {
      return false
    }
    if (needle) {
      const bedNumber = String(bed.bedNumber || '').toLowerCase()
      const wardName = String(bed.wardName || '').toLowerCase()
      if (!bedNumber.includes(needle) && !wardName.includes(needle)) {
        return false
      }
    }
    return true
  })
}
