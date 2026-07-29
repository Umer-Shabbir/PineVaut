// The member's own preferences (DESIGN.md §4.10, Screens.md Screen 22).
//
// **Why this is not the admin's `/settings`.** That screen is household-wide policy — how many copies a file
// gets, how long the trash keeps things, how fast a password can be guessed at — and it is admin-only for the
// reason ARCHITECTURE.md §11 gives: a member changing the replica count is not something this product has a
// concept for. This screen is the opposite in every respect: one person's own view of their own files, visible
// to nobody else, affecting nobody else. An admin has both, and sees both in the nav, which is why they are
// named differently rather than nested.
//
// **Why there is no Save button anywhere on it.** The admin's screen gives each setting its own Save, and the
// argument for that (§4.6) is that these are independent policies and one button over eight of them "makes
// changing the redundancy guarantee feel like the same act as changing the trash window". Every word of that
// applies here — which is why each control saves *on its own*, and then goes one step further: a preference has
// no dangerous value. There is nothing to review before committing, the result is visible the instant it lands
// because the screen is drawn with it, and a Save button in front of a theme switch is a step between somebody
// and something they can already see. So the control **is** the save, applied optimistically and rolled back
// with the reason if the server refuses (`lib/preferences.ts`).
import { useEffect, useState } from 'react';
import { AppShell } from '@/components/AppShell';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { FormBanner } from '@/components/FormBanner';
import { PageHeader } from '@/components/PageHeader';
import { SegmentedControl } from '@/components/SegmentedControl';
import { Select } from '@/components/Select';
import { SkeletonBlock } from '@/components/Skeleton';
import { StatusPill } from '@/components/StatusPill';
import { ToastStack } from '@/components/Toast';
import { useAuthOutletContext } from '@/lib/authContext';
import { errorMessage } from '@/lib/errorMessage';
import { formatBytes } from '@/lib/format';
import { resetPreference, savePreferences, usePreferencesState } from '@/lib/preferences';
import { forgetOfflineData } from '@/lib/preferencesStore';
import { useToasts } from '@/lib/useToasts';
import { indexedDbUploadStore, offlineQueueAvailable } from '@/lib/indexedDbUploadStore';
import { forgetQueuedUploads, heldFor } from '@/lib/offlineUploadQueue';
import * as spacesApi from '@/api/spaces';
import {
  PREFERENCE_GROUP_ORDER,
  type Preference,
  type PreferenceGroup,
  type PreferenceGroupCopy,
  type ResolvedPreferences,
} from '@/types/preferences';
import type { Space } from '@/types/spaces';
import { getPreferences } from '@/api/preferences';
import './Preferences.css';

/**
 * One preference: its label, the sentence saying what it does, the control, and — when it has been moved off
 * the built-in default — the inline way back.
 *
 * The "Default" pill and the inline undo are lifted straight from the admin's setting field (§6.4), because
 * the question they answer is the same one: *is this how it came, or did I change it?* And the undo is inline
 * text rather than a button for the reason stated there — a third control competing with the others is how a
 * row of switches stops being readable.
 */
function PreferenceField({
  preference,
  children,
  onReset,
  busy,
}: {
  preference: Preference;
  children: React.ReactNode;
  onReset: () => void;
  busy: boolean;
}) {
  return (
    <div className="pv-prefs__field">
      <div className="pv-prefs__field-text">
        <div className="pv-prefs__field-label">
          <span>{preference.label}</span>
          {preference.isDefault && <StatusPill tone="neutral">Default</StatusPill>}
        </div>
        <p className="pv-prefs__field-help">{preference.help}</p>
        {!preference.isDefault && (
          <button type="button" className="pv-prefs__undo" onClick={onReset} disabled={busy}>
            Back to default
          </button>
        )}
      </div>
      <div className="pv-prefs__field-control">{children}</div>
    </div>
  );
}

function FieldSkeleton() {
  return (
    <div className="pv-prefs__field">
      <div className="pv-prefs__field-text">
        <SkeletonBlock width="140px" height="13px" />
        <SkeletonBlock width="86%" height="11px" />
      </div>
      <div className="pv-prefs__field-control">
        <SkeletonBlock width="180px" height="32px" radius="var(--radius-control)" />
      </div>
    </div>
  );
}

export default function Preferences() {
  const { user } = useAuthOutletContext();
  const { preferences, resolvedTheme, loaded } = usePreferencesState();
  const { toasts, showToast, dismissToast } = useToasts();

  /**
   * The registry as the server describes it — labels, help, choices, and whether each is at its default.
   *
   * Read here as well as into the store, because the two want different things: the store holds the *values*
   * every screen renders from, and this screen additionally needs the copy and the is-default flags that only
   * this screen shows. Reading it again rather than widening the store keeps a screen-specific concern out of
   * the module every component depends on.
   */
  const [catalogue, setCatalogue] = useState<Preference[] | null>(null);
  const [groups, setGroups] = useState<Record<PreferenceGroup, PreferenceGroupCopy> | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [confirmClear, setConfirmClear] = useState(false);
  const [queuedCount, setQueuedCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const response = await getPreferences();
        if (cancelled) return;
        setCatalogue(response.preferences);
        setGroups(response.groups);
      } catch (err) {
        if (!cancelled) setLoadError(errorMessage(err));
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  // The member's spaces, for the "Open in" picker. Nothing else on this screen needs them, and the list is
  // small enough that asking for it up front beats a select that populates when it is opened.
  useEffect(() => {
    let cancelled = false;
    spacesApi
      .listSpaces()
      .then((list) => {
        if (!cancelled) setSpaces(list);
      })
      .catch(() => {
        // A picker with no spaces in it renders as "Whichever comes first" alone, which is a true statement
        // about what will happen. Worth no interruption.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // How much this browser is actually holding, so the clear button can say what it is about to remove rather
  // than asking the member to take it on trust (DESIGN.md §4.10).
  //
  // `heldFor` rather than `queuedFor`: since uploads survive a reload, this browser holds entries for
  // transfers that are *in progress* as well as ones waiting for a connection, and clearing takes both. A
  // count that only admitted to the second kind would understate what the button does.
  useEffect(() => {
    let cancelled = false;
    if (!offlineQueueAvailable()) return;
    heldFor(indexedDbUploadStore, user.id)
      .then((entries) => {
        if (!cancelled) setQueuedCount(entries.length);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user.id, confirmClear]);

  async function apply(key: string, value: string | null) {
    setBusyKey(key);
    try {
      await savePreferences({ [key]: value } as Partial<ResolvedPreferences>);
      // Re-read the catalogue so the "Default" pill and the inline undo agree with the server, which is the
      // authority on whether a row exists. Deriving it here by comparing against DEFAULT_PREFERENCES would be
      // a second opinion, and the two would disagree the moment a default changed in code.
      const response = await getPreferences();
      setCatalogue(response.preferences);
    } catch (err) {
      showToast(errorMessage(err), 'danger');
    } finally {
      setBusyKey(null);
    }
  }

  async function reset(key: string) {
    setBusyKey(key);
    try {
      await resetPreference(key as keyof ResolvedPreferences);
      const response = await getPreferences();
      setCatalogue(response.preferences);
    } catch (err) {
      showToast(errorMessage(err), 'danger');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleClearOfflineData() {
    setConfirmClear(false);
    forgetOfflineData();
    if (offlineQueueAvailable()) {
      try {
        await forgetQueuedUploads(indexedDbUploadStore);
      } catch {
        showToast("Some queued uploads couldn't be cleared from this device.", 'danger');
        return;
      }
    }
    setQueuedCount(0);
    showToast('Cleared. This device is holding nothing but how you like it to look.');
  }

  function renderControl(preference: Preference) {
    const busy = busyKey === preference.key;

    if (preference.kind === 'space') {
      return (
        <Select
          label={preference.label}
          className="pv-prefs__select"
          value={preference.value ?? ''}
          disabled={busy}
          onChange={(event) => void apply(preference.key, event.target.value || null)}
          options={[
            { value: '', label: 'Whichever comes first' },
            ...spaces.map((space) => ({ value: space.id, label: space.name })),
          ]}
        />
      );
    }

    // A segmented control rather than a select, per §6.4: a small, stable set of mutually exclusive options,
    // all worth seeing at a glance even when unselected. Every preference here has two or three.
    return (
      <SegmentedControl
        label={preference.label}
        value={preference.value ?? ''}
        segments={preference.choices.map((choice) => ({
          value: choice.value,
          label: choice.label,
          disabled: busy,
        }))}
        onChange={(value) => void apply(preference.key, value)}
      />
    );
  }

  const byGroup = (group: PreferenceGroup) => (catalogue ?? []).filter((p) => p.group === group);

  const usageRatio = user.quotaBytes > 0 ? user.usedBytes / user.quotaBytes : 0;

  return (
    <AppShell
      role={user.role}
      displayName={user.displayName}
      email={user.email}
      usedBytes={user.usedBytes}
      quotaBytes={user.quotaBytes}
      breadcrumbItems={[{ id: null, label: 'Preferences' }]}
      onNavigateBreadcrumb={() => {}}
      onUploadClick={() => {}}
    >
      <PageHeader
        title="Preferences"
        description="How PineVault looks and behaves for you. Nobody else sees these, and nothing here changes a file."
      />

      {loadError && (
        <FormBanner tone="danger">
          {loadError} Your preferences are still whatever you last saved — this screen just couldn't read them
          back.
        </FormBanner>
      )}

      {PREFERENCE_GROUP_ORDER.map((group) => {
        const fields = byGroup(group);
        const copy = groups?.[group];
        const isOffline = group === 'offline';

        // A card with nothing in it is not rendered at all — except while loading, where the skeletons are
        // what say the screen is coming (DESIGN.md §6.5).
        if (fields.length === 0 && loaded && catalogue !== null && !isOffline) return null;

        return (
          <Card key={group} label={copy?.title ?? group}>
            {copy && <p className="pv-prefs__intro">{copy.intro}</p>}

            {catalogue === null && !loadError && (
              <>
                <FieldSkeleton />
                <FieldSkeleton />
              </>
            )}

            {fields.map((preference) => (
              <PreferenceField
                key={preference.key}
                preference={preference}
                busy={busyKey === preference.key}
                onReset={() => void reset(preference.key)}
              >
                {renderControl(preference)}
              </PreferenceField>
            ))}

            {/* The one action on this screen, and it belongs in this card rather than in a card of its own:
                "stop keeping things on this device" and "clear what is on this device" are two halves of the
                same thought, and separating them would make the second one look like a repair for the first.

                It is scoped to *this device* and the sentence says so, because that is the only truthful
                scope — the queue and the cached names live in this browser's storage, and PineVault has no
                way to reach into another one (ARCHITECTURE.md §2). */}
            {isOffline && (
              <div className="pv-prefs__action">
                <div className="pv-prefs__field-text">
                  <div className="pv-prefs__field-label">
                    <span>Clear offline data on this device</span>
                  </div>
                  <p className="pv-prefs__field-help">
                    {queuedCount > 0
                      ? `Removes the file names cached in this browser, and ${queuedCount} unfinished upload${queuedCount === 1 ? '' : 's'} it is holding. Files already in your vault are untouched.`
                      : 'Removes the file names cached in this browser. Files already in your vault are untouched.'}
                  </p>
                </div>
                <div className="pv-prefs__field-control">
                  <Button variant="secondary" size="sm" onClick={() => setConfirmClear(true)}>
                    Clear it now
                  </Button>
                </div>
              </div>
            )}

            {/* The near-quota preference is the one whose consequence depends on a number the member has, so
                the card says what that number currently is. A notification setting whose threshold is
                invisible is a promise you cannot check. */}
            {group === 'notifications' && (
              <p className="pv-prefs__note">
                You are using {formatBytes(user.usedBytes)} of {formatBytes(user.quotaBytes)} —{' '}
                {Math.round(usageRatio * 100)}% of your allowance.
              </p>
            )}

            {group === 'appearance' && preferences.theme === 'system' && (
              <p className="pv-prefs__note">
                Following your device: PineVault is showing {resolvedTheme === 'dark' ? 'dark' : 'light'}{' '}
                right now, and will change with it.
              </p>
            )}
          </Card>
        );
      })}

      {/* Not the danger-tinted dialog. Nothing in your vault is destroyed and the remedy is to open the app
          again with a connection — which is the proportionality rule DESIGN.md §5 states, and the same
          reasoning as "sign out everywhere else" on Screen 21. An unfinished upload is the one thing genuinely
          lost, so it is named and counted rather than implied. */}
      <ConfirmDialog
        open={confirmClear}
        title="Clear offline data on this device?"
        description={
          queuedCount > 0
            ? `${queuedCount} unfinished upload${queuedCount === 1 ? '' : 's'} will be dropped and will need choosing again. Everything already in your vault stays exactly as it is.`
            : 'The app will need a connection to open next time. Everything already in your vault stays exactly as it is.'
        }
        confirmLabel="Clear it"
        onConfirm={() => void handleClearOfflineData()}
        onCancel={() => setConfirmClear(false)}
      />

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </AppShell>
  );
}
