import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { api, type List } from '@/lib/api'
import { Badge, Button, FormNotice, Select, SEG_BAR, segClass } from '@/components/ui'
import { SearchBox } from '@/components/rows'
import { cn } from '@/lib/utils'
import type { ReactNode } from 'react'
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
  const [tab, setTab] = useState<'' | 'have' | 'give'>('')
  const [done, setDone] = useState(false)

  const savedRoles = user.role_keys ?? []
  const savedDirect = new Set(perms.data?.direct_keys ?? [])
  const pickedRoles = roleDraft ?? savedRoles
  const direct = directDraft ?? savedDirect

  const rolesChanged = roleDraft !== null && [...roleDraft].sort().join() !== [...savedRoles].sort().join()
  const directChanged = directDraft !== null &&
    (directDraft.size !== savedDirect.size || [...directDraft].some((k) => !savedDirect.has(k)))
  const dirty = rolesChanged || directChanged

  useEffect(() => {
    if (!done) return
    if (roleDraft && [...roleDraft].sort().join() === [...savedRoles].sort().join()) setRoleDraft(null)
    if (directDraft && directDraft.size === savedDirect.size && [...directDraft].every((k) => savedDirect.has(k))) setDirectDraft(null)
  })

  const save = useMutation({
    mutationFn: async () => {
      if (rolesChanged) {
        const res = await api.put<{ unknown_roles?: string[] }>(`/api/v1/admin/users/${user.id}/roles`, { role_keys: pickedRoles })
        if (res?.unknown_roles?.length) throw new Error(`Not recognised: ${res.unknown_roles.join(', ')}. Nothing was changed.`)
      }
      if (directChanged) await api.put(`/api/v1/admin/users/${user.id}/permissions`, { permission_keys: [...direct] })
    },
    /* The saved choice stays on screen until the refetched lists agree with
       it: clearing it first showed the old roles again for a moment. */
    onSuccess: () => {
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
  const shown = held.filter((e) => !q || (e.name + ' ' + e.summary + ' ' + e.workspace).toLowerCase().includes(q))
  const notHeld = list.filter((e) => !has(e))
  const toGive = notHeld.filter((e) => !q || (e.name + ' ' + e.summary + ' ' + e.workspace).toLowerCase().includes(q))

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
  }
  const setRoles = (next: string[]) => { setRoleDraft(next); setDone(false) }

  return (
    <div className="min-w-0 space-y-5">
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
        {/* Two buttons; each opens a clean table with its own search (owner,
            2026-12-09, approved HTML logins-access-exact). */}
        <p className="eyebrow mb-2">Features</p>
        <div className="flex flex-wrap gap-2">
          <Button variant={tab === 'have' ? 'primary' : 'secondary'} ariaExpanded={tab === 'have'} onClick={() => { setTab(tab === 'have' ? '' : 'have'); setFind('') }}>
            What they can open ({held.length}) {tab === 'have' ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </Button>
          <Button variant={tab === 'give' ? 'primary' : 'secondary'} ariaExpanded={tab === 'give'} onClick={() => { setTab(tab === 'give' ? '' : 'give'); setFind('') }}>
            Give a feature {tab === 'give' ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </Button>
        </div>
        {tab && (
          <div className="mt-3 overflow-hidden rounded-xl border bg-card">
            <div className="border-b p-3">
              <SearchBox value={find} onChange={setFind} placeholder={tab === 'have' ? 'Search their features' : 'Search all features'} className="w-full" />
            </div>
            {tab === 'have' ? (
              <FTable head={['Feature', 'What it is', 'Access', '']} empty={!shown.length ? (held.length ? 'None match.' : 'Nothing yet. Add a role or give a feature.') : ''}>
                {shown.map((e) => {
                  const by = fromRoles(e)
                  const action = editActionFor(e.keys[0] ?? e.id, e.workspace)
                  const editByRole = action ? (roleGrants.get(action.editKey) ?? []).length > 0 : false
                  const canChange = action ? editByRole || direct.has(action.editKey) : false
                  return (
                    <tr key={e.id}>
                      <Td><span className="font-medium">{e.name}</span><span className="block text-[12px] text-muted-foreground">{e.workspace}</span><span className="mt-0.5 line-clamp-2 text-[12.5px] font-normal text-muted-foreground sm:hidden">{e.summary}</span></Td>
                      <Td className="hidden text-muted-foreground sm:table-cell"><span className="line-clamp-2" title={e.summary}>{e.summary || '—'}</span></Td>
                      <Td>
                        {action ? (
                          <div className={SEG_BAR} role="group" aria-label={`${e.name}: see only or can change`}>
                            <button type="button" aria-pressed={!canChange} disabled={editByRole} onClick={() => edit([action.editKey], false)} className={cn(segClass(!canChange), 'whitespace-nowrap')}>See only</button>
                            <button type="button" aria-pressed={canChange} disabled={editByRole} onClick={() => edit([action.editKey], true)} className={cn(segClass(canChange), 'whitespace-nowrap')}>Can change</button>
                          </div>
                        ) : <span className="text-[13px] text-muted-foreground">See only</span>}
                      </Td>
                      <Td className="whitespace-nowrap text-right">
                        {by.length ? (
                          <span className="text-[12.5px] text-muted-foreground">From {by.join(', ')}</span>
                        ) : (
                          <Button size="sm" variant="ghost" onClick={() => edit(e.keys, false)}>
                            <X className="h-3.5 w-3.5" /> Take away
                          </Button>
                        )}
                      </Td>
                    </tr>
                  )
                })}
              </FTable>
            ) : (
              <FTable head={['Feature', 'What it is', '', '']} empty={!toGive.length ? 'None match.' : ''}>
                {toGive.map((e) => (
                  <tr key={e.id}>
                    <Td><span className="font-medium">{e.name}</span><span className="block text-[12px] text-muted-foreground">{e.workspace}</span><span className="mt-0.5 line-clamp-2 text-[12.5px] font-normal text-muted-foreground sm:hidden">{e.summary}</span></Td>
                    <Td className="hidden text-muted-foreground sm:table-cell"><span className="line-clamp-2" title={e.summary}>{e.summary || '—'}</span></Td>
                    <Td />
                    <Td className="whitespace-nowrap text-right">
                      <Button size="sm" onClick={() => give(e.id)}>Give</Button>
                    </Td>
                  </tr>
                ))}
              </FTable>
            )}
          </div>
        )}
      </section>

      {save.error && <FormNotice error={save.error} />}
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => save.mutate()} disabled={!dirty || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
        <Button variant="ghost" onClick={() => { setRoleDraft(null); setDirectDraft(null) }} disabled={!dirty || save.isPending}>Cancel</Button>
        <Button variant="ghost" onClick={onClose}>Close</Button>
        <span className="text-[13px] text-muted-foreground">
          {dirty ? 'Not saved yet.' : done ? 'Saved. Shows on their screen within a minute.' : ''}
        </span>
      </div>
    </div>
  )
}

/* A small table for the two feature lists: fixed columns so a long
   description wraps inside its cell instead of pushing Access off screen.
   On phones each row stacks. */
function FTable({ head, empty, children }: { head: string[]; empty: string; children: ReactNode }) {
  return (
    <table className="w-full border-collapse text-[14px] sm:table-fixed [&_td]:!static [&_td]:!max-w-none [&_td]:!bg-transparent [&_td]:!shadow-none [&_td]:!whitespace-normal [&_td]:!py-3 [&_th]:!static [&_th]:!bg-muted/30 [&_tr:hover_td]:!bg-muted/30">
      <colgroup>
        <col className="sm:w-[24%]" />
        <col className="hidden sm:table-column" />
        <col className="sm:w-[210px]" />
        <col className="w-[110px] sm:w-[190px]" />
      </colgroup>
      <thead className="hidden sm:table-header-group">
        <tr>{head.map((h, i) => <th key={i} className="border-b bg-muted/30 px-4 py-2 text-left text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">{h}</th>)}</tr>
      </thead>
      <tbody>
        {empty ? <tr><td colSpan={4} className="px-4 py-3 text-muted-foreground">{empty}</td></tr> : children}
      </tbody>
    </table>
  )
}

function Td({ children, className }: { children?: ReactNode; className?: string }) {
  return <td className={cn('border-b px-4 py-3 align-middle', className)}>{children}</td>
}
