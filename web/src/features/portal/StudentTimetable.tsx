import { lazy, Suspense } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { Bone, NowNextCard, type Period } from './student-kit'

const Timetable = lazy(() => import('../shared/Timetable'))

/* The student's timetable: the now/next card, then the whole week straight
   away (owner, 2026-12-14: no long list of today's periods first). */
export default function StudentTimetable() {
  const s = useQuery({ queryKey: ['portal-summary', 'self'], queryFn: () => api.get<{ today: Period[] }>('/api/v1/portal/summary') })
  const periods = s.data?.today ?? []
  return (
    <>
      <div className="mx-auto w-full max-w-3xl space-y-3 px-4 pt-2 md:px-6 md:pt-6 lg:max-w-none lg:px-8">
        <h1 className="text-[24px] font-semibold leading-tight">Timetable</h1>
        {s.data ? (periods.length > 0 && <NowNextCard periods={periods} />) : <Bone className="h-[76px] w-full rounded-2xl" />}
      </div>
      <Suspense fallback={<div className="px-4"><Bone className="h-64 w-full rounded-2xl" /></div>}><Timetable embedded /></Suspense>
    </>
  )
}
