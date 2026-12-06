import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useAppDialog, useDialogVisible } from './AppDialog';
import { faceFolder, readJournal, writeJournal, type FaceProfile } from './cloudFaceJournal';
import { confirmedSources, listFaceProfiles, removeFaceProfile, selectFaceProfile } from './cloudFaceSelection';
import { loadFaceEnrollment, saveFaceEnrollment } from './faceStorage';
import { bodyName, faceReducer } from './faceModel';
import { formatCloudError, isRemoteCloud } from './localCloud';
import { beginDeletion, completeDeletion, pendingDeletion } from './localDeletion';
import { BodyText } from './faceParts';
import { LanguageSelector, useLocale, type LocaleContextValue } from './i18n';
import { Icon, IconButton } from './icons';
import { SpringPressable } from './motion';
import { SheetFaceThumb } from './SheetFaceThumb';
import { Banner, Button, Screen, SectionTitle } from './shell';
import { fontSize, radius, space, usePalette } from './theme';
import { useAndroidBack } from './useAndroidBack';
import type { LocalSession } from './useCloudFaceJob';

type Props = {
  session: LocalSession;
  onClose: () => void;
  onDeleted: (account: boolean) => void;
  onSessionExpired?: () => void;
  onRegisterFace?: () => void;
  onLogout?: () => Promise<void>;
};

function localizeProfileLabel(label: string, t: LocaleContextValue['t']): string {
  const match = /^인물 (\d+)$/.exec(label.trim());
  return match ? t('profile.defaultName', { n: Number(match[1]) }) : label;
}

function useManagerActions(
  session: LocalSession,
  onDeleted: (account: boolean) => void,
  onLogout?: () => Promise<void>,
  onSessionExpired?: () => void,
) {
  const { locale, t } = useLocale();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const lock = useRef(false);
  async function runLocked(fn: () => Promise<void>, fallbackError: string) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true); setError('');
    try { await fn(); }
    catch (cause) {
      const raw = cause instanceof Error ? cause.message : '';
      if (raw === 'CLOUD_SESSION_REQUIRED' && onSessionExpired) { onSessionExpired(); return; }
      setError(formatCloudError(raw || fallbackError, locale));
    }
    finally { lock.current = false; setBusy(false); }
  }
  const remove = (kind: 'enrollment' | 'account') => runLocked(async () => {
    const existing = pendingDeletion();
    if (!existing) beginDeletion(session.accountId, kind);
    const account = await completeDeletion(session.token, session.accountId, kind);
    onDeleted(account);
  }, t('enroll.deleteFailed'));
  const logout = () => runLocked(async () => {
    if (onLogout) await onLogout();
  }, t('enroll.logoutFailed'));
  return { busy, message, setMessage, error, setError, remove, logout };
}

function profileSubtitle(profile: FaceProfile, active: boolean, t: LocaleContextValue['t']) {
  const bodyId = profile.body?.build ?? profile.face.build;
  const bodyLabel = bodyId ? bodyName(t, bodyId) : undefined;
  const base = profile.face.build
    ? (bodyLabel ? t('profile.unified', { body: bodyLabel }) : t('profile.withBodyShort'))
    : profile.body
      ? (bodyLabel ? t('profile.withBody', { body: bodyLabel }) : t('profile.withBodyShort'))
      : t('profile.faceOnly');
  return active ? `${base} · ${t('profile.selected')}` : base;
}

function ProfileList({ profiles, activeProfileId, disabled, onSelect, onRemove }: {
  profiles: ReadonlyArray<FaceProfile>;
  activeProfileId: string | null;
  disabled: boolean;
  onSelect: (profileId: string) => void;
  onRemove: (profile: FaceProfile) => void;
}) {
  const palette = usePalette();
  const { t } = useLocale();
  if (profiles.length === 0) return null;
  return <>
    <SectionTitle>{t('profile.listTitle', { count: profiles.length })}</SectionTitle>
    <View style={styles.profileList}>
      {profiles.map((profile) => {
        const active = profile.id === activeProfileId;
        const displayLabel = localizeProfileLabel(profile.label, t);
        const subtitle = profileSubtitle(profile, active, t);
        return (
          <View key={profile.id} style={[styles.profileRow, {
            backgroundColor: palette.surface,
            borderColor: active ? palette.accent : palette.border,
            borderWidth: active ? 1.5 : StyleSheet.hairlineWidth,
          }]}>
            <SpringPressable scaleTo={0.98} disabled={disabled} containerStyle={styles.profileTapWrap} style={styles.profileTap}
              accessibilityRole="button" accessibilityLabel={t('profile.selectA11y', { label: displayLabel })}
              accessibilityState={{ selected: active }} onPress={() => onSelect(profile.id)}>
              <SheetFaceThumb path={profile.body?.path ?? profile.face.path} isBody={Boolean(profile.body)}
                label={displayLabel} size={48} borderRadius={radius.sm} />
              <View style={styles.summaryText}>
                <Text style={[styles.profileName, { color: palette.text }]}>{displayLabel}</Text>
                <Text style={[styles.profileMeta, { color: palette.textSecondary }]}>{subtitle}</Text>
              </View>
              <View style={[styles.activeBadge, {
                backgroundColor: active ? palette.accent : 'transparent',
                borderColor: active ? palette.accent : palette.border,
              }]}>
                {active && <Icon name="check" size={12} color={palette.onAccent} />}
              </View>
            </SpringPressable>
            <IconButton name="trash" label={t('common.delete')} kind="text" disabled={disabled} onPress={() => onRemove(profile)} />
          </View>
        );
      })}
    </View>
  </>;
}

function useProfileControls(
  accountId: string,
  actions: ReturnType<typeof useManagerActions>,
  onRegisterFace?: () => void,
) {
  const { t } = useLocale();
  const dialog = useAppDialog();
  const [, setVersion] = useState(0);
  const row = readJournal(accountId);
  const draft = loadFaceEnrollment(faceFolder(accountId));
  const selectProfile = (profileId: string) => {
    writeJournal(accountId, { ...row, ...selectFaceProfile(row, profileId) });
    setVersion(v => v + 1);
  };
  const confirmRemoveProfile = (profile: FaceProfile) => {
    const label = localizeProfileLabel(profile.label, t);
    dialog({
      title: t('profile.deleteTitle', { label }),
      message: t('profile.deleteMsg'),
      actions: [{ label: t('common.delete'), onPress: () => {
        writeJournal(accountId, { ...row, ...removeFaceProfile(row, profile.id) });
        setVersion(v => v + 1);
        actions.setMessage(t('profile.deleted', { label }));
      } }, { label: t('common.cancel'), kind: 'primary' }],
    });
  };
  const registerNewPerson = () => {
    try {
      const reset = faceReducer(faceReducer(draft.state, { type: 'clearShots' }), { type: 'setBody', value: null });
      saveFaceEnrollment(reset, null, faceFolder(accountId));
    } catch { /* ignore */ }
    writeJournal(accountId, { ...row, candidate: null, reviewing: false });
    onRegisterFace?.();
  };
  const clearShots = () => {
    try {
      saveFaceEnrollment(faceReducer(draft.state, { type: 'clearShots' }), null, faceFolder(accountId));
      actions.setMessage(t('enroll.clearShotsDone'));
    } catch { actions.setError(t('enroll.clearShotsFail')); }
  };
  return { row, draft, selectProfile, confirmRemoveProfile, registerNewPerson, clearShots };
}

export function CloudRegistrationManager({ session, onClose, onDeleted, onSessionExpired, onRegisterFace, onLogout }: Props) {
  const palette = usePalette();
  const { t, formatNum } = useLocale();
  const dialog = useAppDialog();
  const dialogVisible = useDialogVisible();
  const actions = useManagerActions(session, onDeleted, onLogout, onSessionExpired);
  const { row, draft, selectProfile, confirmRemoveProfile, registerNewPerson, clearShots } = useProfileControls(
    session.accountId, actions, onRegisterFace,
  );
  const rawDeletion = pendingDeletion();
  const deletion = rawDeletion?.owner === session.accountId ? rawDeletion : null;
  useAndroidBack(!dialogVisible, () => { if (!actions.busy) onClose(); return true; });
  const confirm = (kind: 'enrollment' | 'account') => dialog({
    title: kind === 'account' ? t('enroll.deleteAccountTitle') : t('enroll.deleteFaceTitle'),
    message: t('enroll.deleteConfirmMsg'),
    actions: [{ label: t('common.delete'), onPress: () => void actions.remove(kind) }, { label: t('common.cancel'), kind: 'primary' }],
  });
  const deletionLocked = actions.busy || Boolean(deletion);
  const sources = confirmedSources(row);
  const profiles = listFaceProfiles(row);
  const activeProfileId = row.activeProfileId ?? sources.face?.id ?? null;
  const iconSheet = sources.face ?? sources.body;
  const hasBody = Boolean(sources.body || sources.face?.build);
  const summary = t('profile.summary', {
    shots: draft.state.shots.filter(Boolean).length,
    people: profiles.length,
    body: hasBody ? t('profile.yes') : t('profile.no'),
  });
  return <Screen title={isRemoteCloud ? t('settings.manageAccount') : t('settings.manageFace')} onBack={actions.busy ? undefined : onClose}>
    {isRemoteCloud && <Banner tone="info" message={`${t('settings.credits')} ${formatNum(session.available)}${session.email ? ' · ' + session.email : ''}`} />}
    <View style={[styles.summaryRow, { backgroundColor: palette.surfaceTint, borderColor: palette.border }]}>
      {profiles.length === 0 && iconSheet && <SheetFaceThumb path={iconSheet.path} isBody={!sources.face && Boolean(sources.body)} label={t('detail.myFace')} size={56} />}
      <View style={styles.summaryText}><BodyText>{summary}</BodyText></View>
    </View>
    <ProfileList profiles={profiles} activeProfileId={activeProfileId} disabled={deletionLocked || !!row.pending}
      onSelect={selectProfile} onRemove={confirmRemoveProfile} />
    {onRegisterFace && <Button label={t('settings.addPerson')} kind="primary" disabled={deletionLocked} onPress={registerNewPerson} />}
    <LanguageSelector />
    <Button label={t('settings.clearShots')} disabled={deletionLocked || !!row.pending} onPress={clearShots} />
    <Button label={t('settings.deleteFace')} disabled={deletionLocked} onPress={() => confirm('enrollment')} />
    {isRemoteCloud && onLogout && <Button label={t('common.logout')} disabled={actions.busy} onPress={() => void actions.logout()} />}
    <Button label={t('settings.deleteAccount')} disabled={deletionLocked} onPress={() => confirm('account')} />
    {deletion && <Button label={deletion.kind === 'account' ? t('enroll.continueDeleteAccount') : t('enroll.continueDeleteFace')}
      disabled={actions.busy} onPress={() => void actions.remove(deletion.kind)} />}
    {!!actions.message && <Banner tone="info" message={actions.message} />}
    {!!actions.error && <Banner tone="error" message={actions.error} />}
  </Screen>;
}

const styles = StyleSheet.create({
  summaryRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.card, padding: space.md,
  },
  summaryText: { flex: 1 },
  profileList: { gap: space.sm },
  profileRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.xs,
    borderRadius: radius.card, padding: space.sm, paddingRight: space.xs,
  },
  profileTapWrap: { flex: 1 },
  profileTap: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.md },
  activeBadge: {
    width: 20, height: 20, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center', justifyContent: 'center',
  },
  profileName: { fontSize: fontSize.body, lineHeight: Math.round(fontSize.body * 1.35), fontWeight: '600', includeFontPadding: false },
  profileMeta: { fontSize: fontSize.caption, lineHeight: Math.round(fontSize.caption * 1.35), includeFontPadding: false },
});
