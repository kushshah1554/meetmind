'use client';

import { inviteSchema, memberListSchema } from '@meetmind/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useConfirm } from '@/components/confirm';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/providers';
import { apiGet, apiSend, useMe } from '@/lib/api';

const ROLES = ['owner', 'member', 'viewer'];
const selectClass = 'rounded-md border bg-background px-2 py-1';

export default function SettingsPage() {
  const { data: me } = useMe();
  const owner = me?.workspace.role === 'owner';
  const client = useQueryClient();
  const toast = useToast();
  const [confirm, confirmation] = useConfirm();
  const members = useQuery({
    queryKey: ['members'],
    queryFn: () => apiGet('/workspace/members', memberListSchema),
    enabled: owner,
  });
  const change = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role?: string }) =>
      apiSend(
        role ? 'PATCH' : 'DELETE',
        `/workspace/members/${userId}`,
        role ? { role } : undefined,
      ),
    onSuccess: () => toast('Saved.'),
    onSettled: () => client.invalidateQueries({ queryKey: ['members'] }),
  });
  const invite = useMutation({
    mutationFn: async (role: string) => {
      const response = await apiSend('POST', '/workspace/invites', { role });
      const { token } = inviteSchema.parse(await response.json());
      return `${window.location.origin}/invite#${token}`;
    },
  });
  const revoke = useMutation({
    mutationFn: () => apiSend('DELETE', '/workspace/invites'),
    onSuccess: () => invite.reset(),
  });
  const retention = useMutation({
    mutationFn: (days: number | null) =>
      apiSend('PATCH', '/workspace', { audioRetentionDays: days }),
    onSuccess: () => {
      toast('Saved.');
      return client.invalidateQueries({ queryKey: ['me'] });
    },
  });
  const failed = members.error ?? change.error ?? invite.error ?? revoke.error ?? retention.error;

  return (
    <div className="max-w-2xl space-y-6">
      <h1 className="text-2xl font-semibold">Settings</h1>
      {me && !owner && <p>Only the owner of this workspace can manage its members.</p>}
      {owner && (
        <>
          <section aria-label="Members" className="space-y-2">
            <h2 className="font-semibold">Members</h2>
            <ul className="space-y-2 text-sm">
              {members.data?.items.map((m) => {
                // A personal workspace shares its owner's id.
                const fixed = m.userId === me.workspace.id;
                return (
                  <li key={m.userId} className="flex flex-wrap items-center gap-2">
                    <span className="flex-1">
                      {m.name} <span className="text-muted-foreground">{m.email}</span>
                    </span>
                    <select
                      aria-label={`Role of ${m.name}`}
                      className={selectClass}
                      value={m.role}
                      disabled={fixed || change.isPending}
                      onChange={(e) => change.mutate({ userId: m.userId, role: e.target.value })}
                    >
                      {ROLES.map((r) => (
                        <option key={r}>{r}</option>
                      ))}
                    </select>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={fixed || change.isPending}
                      onClick={() =>
                        confirm({
                          title: `Remove ${m.name}?`,
                          description: `${m.email} loses access to every meeting in this workspace.`,
                          action: 'Remove',
                          onConfirm: () => change.mutate({ userId: m.userId }),
                        })
                      }
                    >
                      Remove
                    </Button>
                  </li>
                );
              })}
            </ul>
          </section>
          <section aria-label="Recordings" className="space-y-2">
            <h2 className="font-semibold">Recordings</h2>
            <label className="flex items-center gap-2 text-sm">
              Delete recordings after
              <select
                className={selectClass}
                value={me.workspace.audioRetentionDays ?? ''}
                disabled={retention.isPending}
                onChange={(e) => {
                  const days = e.target.value ? Number(e.target.value) : null;
                  if (days === null) return retention.mutate(null);
                  confirm({
                    title: `Delete recordings ${days} days after upload?`,
                    description:
                      'Existing recordings older than that are deleted too, within about an hour. This cannot be undone.',
                    action: 'Delete recordings',
                    onConfirm: () => retention.mutate(days),
                  });
                }}
              >
                <option value="">never</option>
                {[7, 30, 90, 365].map((d) => (
                  <option key={d} value={d}>
                    {d} days
                  </option>
                ))}
              </select>
            </label>
            <p className="text-sm text-muted-foreground">
              Only the audio and video go. Transcripts, summaries and search stay until you delete
              the meeting.
            </p>
          </section>
          <section aria-label="Invite" className="space-y-2">
            <h2 className="font-semibold">Invite someone</h2>
            <form
              className="flex flex-wrap items-center gap-2 text-sm"
              onSubmit={(event) => {
                event.preventDefault();
                invite.mutate(String(new FormData(event.currentTarget).get('role')));
              }}
            >
              <label htmlFor="role">As</label>
              <select id="role" name="role" className={selectClass}>
                <option>member</option>
                <option>viewer</option>
              </select>
              <Button type="submit" disabled={invite.isPending}>
                Make invite link
              </Button>
              <Button type="button" variant="outline" onClick={() => revoke.mutate()}>
                Cancel unused links
              </Button>
            </form>
            {invite.data && (
              <>
                <Input
                  readOnly
                  aria-label="Invite link"
                  value={invite.data}
                  onFocus={(e) => e.target.select()}
                />
                <p className="text-xs text-muted-foreground">
                  Send it to one person. It works once, for 7 days, and is not shown again.
                </p>
              </>
            )}
            {revoke.isSuccess && <p role="status">Unused links no longer work.</p>}
          </section>
        </>
      )}
      {failed && <p role="alert">{failed.message}</p>}
      {confirmation}
    </div>
  );
}
