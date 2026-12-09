import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { api, type List } from '@/lib/api'
import { Badge, Button, FormNotice, Select, SEG_BAR, segClass } from '@/components/ui'
import { SearchBox } from '@/components/rows'
import { cn } from '@/lib/utils'
import type { Role } from '../super_admin/RolePicker'
import { editActionFor, entries, extrasFor, type Entry, type FeatureItem } from './featureCatalog'

/* ONE STAFF MEMBER'S ACCESS, OPENED IN THEIR ROW (owner, 2026-12-09).

   Three things, in the order the office asks them: which roles they have
   (add or take away), which features they can open (search them, see only
   or can change, take away), and a search box to give one more. Nothing
   applies until Save: the owner did not want changes "given directly". */

const AUTOMATIC: Record<string, true> = { class_teacher: true, subject_head: true }

interface Perms { user_id: string; role_keys: string[]; direct_keys: string[] }

export function StaffAccessPanel({ user, roles, onClose }: {
  user: { id: string; full_name: string; role_keys: string[] }
  roles: Role[]
  onClose: () => void
}) {
  const qc = useQueryClient()
  const perms = useQuery({
    queryKey: ['user-permissions', user.id],
    queryFn: () => api.get<Perms>(`/api/v1/admin/users/${user.id}/permissions`),
  })
  const catalog = useQuery({
    queryKey: ['feature-catalog'],
    queryFn: () => api.get<List<FeatureItem>>('/api/v1/admin/features'),
  })

  const [roleDraft, setRoleDraft] = useState<string[] | null>(null)
  const [directDraft, setDirectDraft] = useState<Set<string> | null>(null)
  const [find, setFind] = useState('')
  const [adding, setAdding] = useState('')
  const [openF, setOpenF] = useState('')
  const [done, setDone] = useState(false)

  const savedRoles = user.role_keys ?? []
  const savedDirect = new Set(perms.data?.direct_keys ?? [])
  const pickedRoles = roleDraft ?? savedRoles
  const direct = directDraft ?? savedDirect

  const rolesChanged = roleDraft !== null && [...roleDraft].sort().join() !== [...savedRoles].sort().join()
  const directChanged = directDraft !== null &&
    (directDraft.size !== savedDirect.size || [...directDraft].some((k) => !savedDirect.has(k)))
  const dirty = rolesChanged || directChanged

  const save = useMutation({
    mutationFn: async () => {
      if (rolesChanged) {
        const res = await api.put<{ unknown_roles?: string[] }>(`/api/v1/admin/users/${user.id}/roles`, { role_keys: pickedRoles })
        if (res?.unknown_roles?.length) throw new Error(`Not recognised: ${res.unknown_roles.join(', ')}. Nothing was changed.`)
      }
      if (directChanged) await api.put(`/api/v1/admin/users/${user.id}/permissions`, { permission_keys: [...direct] })
    },
    onSuccess: () => {
      setRoleDraft(null)
      setDirectDraft(null)
      setDone(true)
      qc.invalidateQueries({ queryKey: ['user-permissions', user.id] })
      qc.invalidateQueries({ queryKey: ['school-logins'] })
    },
  })

  if (perms.isLoading || catalog.isLoading) return <p className="text-[14px] text-muted-foreground">Loading {user.full_name}’s access…</p>
  if (perms.error || catalog.error) return <FormNotice error={perms.error ?? catalog.error} />

  const roleName = (k: string) => roles.find((r) => r.key === k)?.name ?? k
  /* What the roles in the list right now give, so an added role counts before Save. */
  const roleGrants = new Map<string, string[]>()
  for (const r of roles) if (pickedRoles.includes(r.key)) for (const k of r.permission_keys ?? []) roleGrants.set(k, [...(roleGrants.get(k) ?? []), r.name])

  const list = entries(catalog.data?.items ?? [])
  const fromRoles = (e: Entry) => [...new Set(e.keys.flatMap((k) => roleGrants.get(k) ?? []))]
  const has = (e: Entry) => fromRoles(e).length > 0 || e.keys.some((k) => direct.has(k))
  const held = list.filter(has)
  const q = find.trim().toLowerCase()
  const shown = held.filter((e) => !q || e.name.toLowerCase().includes(q) || e.workspace.toLowerCase().includes(q))
  const notHeld = list.filter((e) => !has(e))

  const edit = (keys: string[], on: boolean) => {
    const next = new Set(direct)
    for (const k of keys) if (on) next.add(k); else next.delete(k)
    setDirectDraft(next)
    setDone(false)
  }
  const give = (id: string) => {
    const e = list.find((x) => x.id === id)
    if (!e) return
    const action = editActionFor(e.keys[0] ?? e.id, e.workspace)
    edit([...e.keys, ...(action ? [action.editKey] : []), ...extrasFor(e.keys[0] ?? e.id).map((x) => x.key)], true)
    setAdding('')
  }
  const setRoles = (next: string[]) => { setRoleDraft(next); setDone(false) }

  return (
    <div className="sticky left-0 max-w-[min(100%,calc(100vw-2rem))] space-y-5 lg:max-w-[min(100%,calc(100vw-20rem))]">
      <section>
        <p className="eyebrow mb-2">Roles</p>
        <div className="flex flex-wrap gap-1.5">
          {pickedRoles.length === 0 && <span className="text-[14px] text-muted-foreground">No roles</span>}
          {pickedRoles.map((k) => (
            <span key={k} className="inline-flex items-center gap-1">
              <Badge tone="info">{roleName(k)}</Badge>
              {!AUTOMATIC[k] && (
                <Button size="sm" variant="ghost" title={`Take away ${roleName(k)}`} onClick={() => setRoles(pickedRoles.filter((x) => x !== k))}>
                  <X className="h-3.5 w-3.5" />
                </Button>
              )}
            </span>
          ))}
        </div>
        <div className="mt-2 sm:max-w-sm">
          <Select
            value=""
            placeholder="Add a role"
            onChange={(v) => v && setRoles([...pickedRoles, v])}
            options={roles.filter((r) => !pickedRoles.includes(r.key) && !AUTOMATIC[r.key]).map((r) => ({ value: r.key, label: r.name }))}
          />
        </div>
      </section>

      <section>
        {/* Give a feature beside the list, at the top; both searchable
            (owner, 2026-12-09). */}
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 sm:min-w-[220px]">
            <p className="eyebrow mb-2">What they can open ({held.length})</p>
            <SearchBox value={find} onChange={setFind} placeholder="Search their features" className="w-full" />
          </div>
          <div className="w-full sm:w-auto sm:min-w-[260px] sm:flex-1">
            <p className="eyebrow mb-2">Give a feature</p>
            <Select
              value={adding}
              placeholder="Type to search all features"
              onChange={give}
              options={notHeld.map((e) => ({ value: e.id, label: `${e.name} · ${e.workspace}` }))}
            />
          </div>
        </div>
        <ul className="mt-3 divide-y overflow-hidden rounded-xl border bg-card">
          {shown.length === 0 && <li className="px-3 py-3 text-[14px] text-muted-foreground">{held.length ? 'None match.' : 'Nothing yet. Add a role or give a feature.'}</li>}
          {shown.map((e) => {
            const by = fromRoles(e)
            const action = editActionFor(e.keys[0] ?? e.id, e.workspace)
            const editByRole = action ? (roleGrants.get(action.editKey) ?? []).length > 0 : false
            const canChange = action ? editByRole || direct.has(action.editKey) : false
            const isOpen = openF === e.id
            return (
              <li key={e.id}>
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => setOpenF(isOpen ? '' : e.id)}
                  className={cn('flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted/40', isOpen && 'bg-muted/40')}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium">{e.name}</span>
                    <span className="block truncate text-[12.5px] text-muted-foreground">{e.workspace}</span>
                  </span>
                  {action && <Badge tone={canChange ? 'primary' : 'neutral'}>{canChange ? 'Can change' : 'See only'}</Badge>}
                  {isOpen ? <ChevronUp className="h-4 w-4 shrink-0 text-muted-foreground" /> : <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />}
                </button>
                {isOpen && (
                  <div className="space-y-2 px-3 pb-3 text-[13px]">
                    {e.summary && <p className="text-muted-foreground">{e.summary}</p>}
                    <p className="text-muted-foreground">{by.length ? `Comes from their role: ${by.join(', ')}. Take the role away to remove it.` : 'Given to them directly.'}</p>
                    <div className="flex flex-wrap items-center gap-2">
                      {action && (
                        <div className={SEG_BAR} role="group" aria-label={`${e.name}: see only or can change`}>
                          <button type="button" aria-pressed={!canChange} disabled={editByRole} onClick={() => edit([action.editKey], false)} className={cn(segClass(!canChange), 'whitespace-nowrap')}>See only</button>
                          <button type="button" aria-pressed={canChange} disabled={editByRole} onClick={() => edit([action.editKey], true)} className={cn(segClass(canChange), 'whitespace-nowrap')}>Can change</button>
                        </div>
                      )}
                      {by.length === 0 && (
                        <Button size="sm" variant="secondary" onClick={() => { edit(e.keys, false); setOpenF('') }}>
                          <X className="h-3.5 w-3.5" /> Take away
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      </section>

      {save.error && <FormNotice error={save.error} />}
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => save.mutate()} disabled={!dirty || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
        <Button variant="ghost" onClick={() => { setRoleDraft(null); setDirectDraft(null) }} disabled={!dirty || save.isPending}>Cancel</Button>
        <Button variant="ghost" onClick={onClose}>Close</Button>
        <span className="text-[13px] text-muted-foreground">
          {dirty ? 'Not saved yet.' : done ? 'Saved. Takes effect the next time they sign in.' : ''}
        </span>
      </div>
    </div>
  )
}
