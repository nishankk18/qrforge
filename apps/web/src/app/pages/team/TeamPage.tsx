/**
 * Team (GET /team): members with roles, pending invites, seat usage and the invite dialog.
 *
 * Permissions (the server enforces them too):
 * - admin+ can invite, revoke invites, change roles and remove members;
 * - only the owner can hand over ownership (choosing "Owner" for someone moves ownership; the old owner becomes admin);
 * - nobody can change the owner's role or remove the owner; anyone except the owner can leave, as long as they belong
 *   to another workspace too (leaving the only one would leave them without any workspace: canLeaveWorkspace).
 */
import {
  BRAND,
  CreateInviteInputSchema,
  INVITABLE_ROLES,
  ROLES,
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  formatLimit,
  formatNumber,
  issuesToFields,
  type CreateInviteResponse,
  type InvitableRole,
  type Role,
  type TeamMember,
  type TeamResponse,
} from '@qrforge/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, errorMessage, fieldErrors, queryKeys, setActiveOrgId } from '../../api/client';
import {
  ErrorState,
  canLeaveWorkspace,
  openUpgradeDialog,
  useHasRole,
  useMarkOnboarding,
  useMeData,
} from '../../shell';
import {
  Badge,
  Banner,
  Button,
  Card,
  CopyButton,
  Dialog,
  EmptyState,
  Field,
  Input,
  PageHeader,
  PageSpinner,
  ProgressBar,
  RadioCards,
  Select,
  useConfirm,
  useToast,
} from '../../ui';

const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

export default function TeamPage() {
  const me = useMeData();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const isAdmin = useHasRole('admin');
  const isOwner = me.role === 'owner';
  const canLeave = canLeaveWorkspace(me);
  const [inviteOpen, setInviteOpen] = useState(false);

  const team = useQuery({
    queryKey: queryKeys.team,
    queryFn: ({ signal }) => api.get<TeamResponse>('/team', undefined, { signal }),
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: queryKeys.team });
    void qc.invalidateQueries({ queryKey: queryKeys.me });
  };

  const changeRole = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: Role }) =>
      api.patch<TeamMember>(`/team/members/${encodeURIComponent(userId)}`, { role }),
    onSuccess: (_m, { role }) => {
      toast.success(role === 'owner' ? 'Ownership handed over' : 'Role updated');
      refresh();
    },
    onError: (err) => toast.error('Could not change the role', errorMessage(err)),
  });

  const removeMember = useMutation({
    mutationFn: (userId: string) => api.del(`/team/members/${encodeURIComponent(userId)}`),
    onSuccess: () => {
      toast.success('Member removed');
      refresh();
    },
    onError: (err) => toast.error('Could not remove the member', errorMessage(err)),
  });

  const revokeInvite = useMutation({
    mutationFn: (id: string) => api.del(`/team/invites/${encodeURIComponent(id)}`),
    onSuccess: () => {
      toast.success('Invite cancelled');
      refresh();
    },
    onError: (err) => toast.error('Could not cancel the invite', errorMessage(err)),
  });

  const onRoleChange = async (member: TeamMember, role: Role) => {
    if (role === member.role) return;
    if (role === 'owner') {
      const ok = await confirm({
        title: `Make ${member.name || member.email} the owner?`,
        message:
          'They get full control of this workspace, including billing and deleting it. You will become an admin.',
        confirmLabel: 'Hand over ownership',
        tone: 'danger',
      });
      if (!ok) return;
    }
    changeRole.mutate({ userId: member.userId, role });
  };

  const onRemove = async (member: TeamMember) => {
    const ok = await confirm({
      title: `Remove ${member.name || member.email}?`,
      message: 'They lose access to this workspace right away. Their codes stay here.',
      confirmLabel: 'Remove',
      tone: 'danger',
    });
    if (ok) removeMember.mutate(member.userId);
  };

  const onLeave = async () => {
    const ok = await confirm({
      title: `Leave ${me.org.name}?`,
      message: 'You lose access to its codes and analytics. An admin can invite you again later.',
      confirmLabel: 'Leave workspace',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api.del(`/team/members/${encodeURIComponent(me.user.id)}`);
      toast.success(`You left ${me.org.name}`);
      setActiveOrgId(null);
      navigate('/', { replace: true });
      void qc.resetQueries();
    } catch (err) {
      toast.error('Could not leave the workspace', errorMessage(err));
    }
  };

  if (team.isPending) return <PageSpinner label="Loading your team" />;
  if (team.isError) {
    return (
      <>
        <PageHeader title="Team" />
        <ErrorState error={team.error} onRetry={() => void team.refetch()} title="Could not load your team" />
      </>
    );
  }

  const { members, invites, seats } = team.data;
  const full = seats.limit !== null && seats.used >= seats.limit;
  const busyUser = changeRole.isPending
    ? changeRole.variables?.userId
    : removeMember.isPending
      ? removeMember.variables
      : null;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Team"
        description="Invite people to work on your codes together."
        actions={
          isAdmin ? (
            <Button
              leftIcon="plus"
              onClick={() =>
                full ? openUpgradeDialog({ reason: 'plan_limit', limit: 'seats' }) : setInviteOpen(true)
              }
            >
              Invite someone
            </Button>
          ) : undefined
        }
      />

      <SeatsCard used={seats.used} limit={seats.limit} canUpgrade={isAdmin} />

      <Card as="section" padding="none" aria-labelledby="members-title">
        <div className="px-5 pb-2 pt-5 sm:px-6">
          <h2 id="members-title" className="font-display text-lg font-bold text-ink">
            Members
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="text-muted">
              <tr className="border-b border-line">
                <th scope="col" className="px-5 py-2 font-semibold sm:px-6">
                  Person
                </th>
                <th scope="col" className="w-48 px-3 py-2 font-semibold">
                  Role
                </th>
                <th scope="col" className="px-3 py-2 font-semibold">
                  Joined
                </th>
                <th scope="col" className="px-5 py-2 text-right font-semibold sm:px-6">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {members.map((m) => {
                const self = m.userId === me.user.id;
                const editable = isAdmin && !self && m.role !== 'owner';
                const options: Role[] = isOwner ? [...ROLES] : [...INVITABLE_ROLES];
                return (
                  <tr key={m.userId} className="border-b border-line last:border-0">
                    <th scope="row" className="px-5 py-3 font-normal sm:px-6">
                      <span className="flex flex-col">
                        <span className="font-semibold text-ink">
                          {m.name || m.email}
                          {self && <span className="ml-2 font-normal text-muted">(you)</span>}
                        </span>
                        {m.name && <span className="text-[13px] text-muted">{m.email}</span>}
                      </span>
                    </th>
                    <td className="px-3 py-3">
                      {editable ? (
                        <Select
                          aria-label={`Role for ${m.name || m.email}`}
                          value={m.role}
                          disabled={busyUser === m.userId}
                          onChange={(e) => void onRoleChange(m, e.target.value as Role)}
                        >
                          {options.map((r) => (
                            <option key={r} value={r}>
                              {ROLE_LABELS[r]}
                            </option>
                          ))}
                        </Select>
                      ) : (
                        <Badge tone={m.role === 'owner' ? 'ink' : 'neutral'}>{ROLE_LABELS[m.role]}</Badge>
                      )}
                    </td>
                    <td className="px-3 py-3 text-body">{DATE.format(m.createdAt)}</td>
                    <td className="px-5 py-3 text-right sm:px-6">
                      {self
                        ? m.role !== 'owner' &&
                          canLeave && (
                            <Button variant="ghost" size="sm" onClick={() => void onLeave()}>
                              Leave
                            </Button>
                          )
                        : editable && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-danger hover:bg-danger-soft hover:text-danger"
                              loading={removeMember.isPending && removeMember.variables === m.userId}
                              onClick={() => void onRemove(m)}
                            >
                              Remove
                            </Button>
                          )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {isOwner && members.length > 1 && (
          <p className="border-t border-line px-5 py-3 text-[13px] text-muted sm:px-6">
            To leave this workspace, first make someone else the owner.
          </p>
        )}
        {!isOwner && !canLeave && (
          <p className="border-t border-line px-5 py-3 text-[13px] text-muted sm:px-6">
            This is your only workspace, so you can&apos;t leave it. To stop using {BRAND.name}, delete your
            account in{' '}
            <Link to="/settings?tab=privacy" className="font-semibold">
              Settings → Privacy &amp; data
            </Link>
            .
          </p>
        )}
      </Card>

      <Card as="section" padding="none" aria-labelledby="invites-title">
        <div className="px-5 pb-2 pt-5 sm:px-6">
          <h2 id="invites-title" className="font-display text-lg font-bold text-ink">
            Pending invites
          </h2>
        </div>
        {invites.length === 0 ? (
          <EmptyState
            compact
            icon="mail"
            title="No pending invites"
            description={isAdmin ? 'Invites you send show up here until they are accepted.' : undefined}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="text-muted">
                <tr className="border-b border-line">
                  <th scope="col" className="px-5 py-2 font-semibold sm:px-6">
                    Email
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Role
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Expires
                  </th>
                  <th scope="col" className="px-5 py-2 text-right font-semibold sm:px-6">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {invites.map((inv) => (
                  <tr key={inv.id} className="border-b border-line last:border-0">
                    <th scope="row" className="px-5 py-3 font-medium text-ink sm:px-6">
                      {inv.email}
                    </th>
                    <td className="px-3 py-3">
                      <Badge>{ROLE_LABELS[inv.role]}</Badge>
                    </td>
                    <td className="px-3 py-3 text-body">
                      {inv.expiresAt < Date.now() ? (
                        <Badge tone="warning">Expired</Badge>
                      ) : (
                        DATE.format(inv.expiresAt)
                      )}
                    </td>
                    <td className="px-5 py-3 text-right sm:px-6">
                      {isAdmin && (
                        <Button
                          variant="ghost"
                          size="sm"
                          loading={revokeInvite.isPending && revokeInvite.variables === inv.id}
                          onClick={async () => {
                            const ok = await confirm({
                              title: `Cancel the invite for ${inv.email}?`,
                              message: 'The link in their email stops working.',
                              confirmLabel: 'Cancel invite',
                              cancelLabel: 'Keep it',
                              tone: 'danger',
                            });
                            if (ok) revokeInvite.mutate(inv.id);
                          }}
                        >
                          Cancel invite
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {!isAdmin && (
        <p className="text-[13px] text-muted">Only workspace admins can invite people and change roles.</p>
      )}

      <InviteDialog
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        onInvited={() => refresh()}
        seatsLeft={seats.limit === null ? null : Math.max(0, seats.limit - seats.used)}
      />
    </div>
  );
}

function SeatsCard({ used, limit, canUpgrade }: { used: number; limit: number | null; canUpgrade: boolean }) {
  const full = limit !== null && used >= limit;
  return (
    <Card as="section" aria-labelledby="seats-title" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="seats-title" className="font-sans text-base font-semibold text-ink">
          Seats
        </h2>
        <p className="text-sm text-body">
          <span className="font-semibold text-ink">{formatNumber(used)}</span> of {formatLimit(limit)} used
          <span className="text-muted"> · pending invites count too</span>
        </p>
      </div>
      {limit !== null && limit > 0 && (
        <ProgressBar
          value={used / limit}
          label={`Seats used: ${formatNumber(used)} of ${formatLimit(limit)}`}
          tone={full ? 'danger' : used / limit >= 0.8 ? 'amber' : 'accent'}
        />
      )}
      {full && (
        <Banner
          tone="warning"
          title="All seats are in use"
          action={
            canUpgrade ? (
              <Button
                variant="amber"
                size="sm"
                onClick={() => openUpgradeDialog({ reason: 'plan_limit', limit: 'seats' })}
              >
                Get more seats
              </Button>
            ) : undefined
          }
        >
          {canUpgrade
            ? 'Upgrade your plan, remove someone or cancel a pending invite to add another person.'
            : 'Ask a workspace admin to upgrade the plan.'}
        </Banner>
      )}
    </Card>
  );
}

function InviteDialog({
  open,
  onClose,
  onInvited,
  seatsLeft,
}: {
  open: boolean;
  onClose: () => void;
  onInvited: () => void;
  seatsLeft: number | null;
}) {
  const toast = useToast();
  const markOnboarding = useMarkOnboarding();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<InvitableRole>('editor');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [devLink, setDevLink] = useState<string | null>(null);

  const invite = useMutation({
    mutationFn: (body: { email: string; role: InvitableRole }) =>
      api.post<CreateInviteResponse>('/team/invites', body),
    onSuccess: (res) => {
      toast.success(`Invite sent to ${res.email}`);
      markOnboarding({ invitedTeam: true });
      onInvited();
      if (res.devLink) setDevLink(res.devLink);
      else close();
    },
    onError: (err) => {
      const fields = fieldErrors(err);
      setErrors(Object.keys(fields).length ? fields : { email: errorMessage(err) });
    },
  });

  const close = () => {
    setEmail('');
    setRole('editor');
    setErrors({});
    setDevLink(null);
    invite.reset();
    onClose();
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = CreateInviteInputSchema.safeParse({ email, role });
    if (!parsed.success) {
      setErrors(issuesToFields(parsed.error.issues));
      return;
    }
    setErrors({});
    invite.mutate({ email: parsed.data.email, role: parsed.data.role });
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title={devLink ? 'Invite sent' : 'Invite someone'}
      description={
        devLink
          ? undefined
          : seatsLeft !== null
            ? `They get an email with a link to join. ${seatsLeft} ${seatsLeft === 1 ? 'seat' : 'seats'} left.`
            : 'They get an email with a link to join.'
      }
      dismissible={!invite.isPending}
      footer={
        devLink ? (
          <Button onClick={close}>Done</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={close} disabled={invite.isPending}>
              Cancel
            </Button>
            <Button type="submit" form="invite-form" loading={invite.isPending}>
              Send invite
            </Button>
          </>
        )
      }
    >
      {devLink ? (
        <div className="flex flex-col gap-3">
          <p className="text-[15px] text-body">
            Development mode: emails are not sent, so here is the invite link.
          </p>
          <div className="flex items-center gap-2 rounded-control border border-line bg-paper-2 px-3 py-2">
            <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-body">{devLink}</span>
            <CopyButton value={devLink} iconOnly label="Copy invite link" />
          </div>
        </div>
      ) : (
        <form id="invite-form" onSubmit={submit} className="flex flex-col gap-5" noValidate>
          <Field label="Email address" error={errors.email} required>
            <Input
              type="email"
              autoComplete="off"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@company.com"
              autoFocus
            />
          </Field>
          <RadioCards<InvitableRole>
            label="Role"
            value={role}
            onChange={setRole}
            columns={1}
            options={INVITABLE_ROLES.map((r) => ({
              value: r,
              label: ROLE_LABELS[r],
              description: ROLE_DESCRIPTIONS[r],
            }))}
          />
          {errors.role && <p className="text-[13px] text-danger">{errors.role}</p>}
        </form>
      )}
    </Dialog>
  );
}
