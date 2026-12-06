import { useEffect, useState } from 'react';
import type { Workspace } from './PreviewApp';
import type { BodyId } from './faceModel';
import { observeCaptureTraffic } from './captureTrafficProbe';
import { FaceScreens } from './FaceScreens';
import { faceSlot } from './styleFraming';
import { useFeedCover } from './usePresetFeed';
import { usePhotoInput } from './photoInputLifetime';

export function useEnrollmentBrowse(app: Workspace) {
  const [trip, setTrip] = useState<{ id: number; input: string | null; restore: () => void } | null>(null);
  const { reference, trial, face, state, dispatch } = app;
  usePhotoInput(trip?.id === reference.job?.id ? trip?.input : null);
  function browse() {
    if (!reference.job) return;
    const restoreFace = face.restorePoint();
    setTrip({ id: reference.job.id, input: trial.input, restore: () => {
      restoreFace();
      trial.setPages(trial.pages);
      trial.setStyle(trial.style);
      trial.selectInput(trial.input);
      trial.setRatio(trial.ratio);
      reference.changeFraming(reference.framing);
      reference.setSource(reference.source);
      dispatch({ type: 'resumeTab', tab: state.tab, stack: state.stacks[state.tab] });
      app.setViewer(null);
      setTrip(null);
    } });
    trial.setPages([]);
    trial.setStyle(null);
    app.setViewer(null);
    dispatch({ type: 'openStyleHome' });
  }
  const notice = trip && reference.job?.id === trip.id ? reference.job : null;
  return { browse, notice, resume: notice ? trip?.restore : undefined };
}

export function EnrollmentScreens({ app, active, onBrowse }: { app: Workspace; active: boolean; onBrowse: () => void }) {
  const { face, reference, trial, state, dispatch } = app;
  const chosen = face.fromStyle.current ? trial.style : null;
  const cover = useFeedCover(chosen?.cover ?? "", active && !!chosen && (face.page === 16 || face.page === 17));
  const capturing = active && (face.page === 14 || face.page === 15);
  useEffect(() => capturing ? observeCaptureTraffic() : undefined, [capturing]);
  const finish = () => {
    if (state.sessionFaceCardId) dispatch({ type: 'closeFaceCard', itemId: state.sessionFaceCardId });
    if (face.fromStyle.current && trial.style) {
      if (faceSlot(reference.framing).enabled) reference.setSource("face");
      if (reference.framing.framing === "full" && faceSlot(reference.framing).enabled) face.open(17);
      else trial.back();
    } else face.open(18);
  };
  const bodyDone = (body: BodyId | null) => {
    if (body) {
      if (trial.requireFaceAccount()) reference.prepareBody(body);
      return;
    }
    reference.dismissBodyJob();
    if (face.fromStyle.current) trial.back();
    else face.open(18);
  };
  return <FaceScreens active={active} page={face.page} state={reference.state} dispatch={(action) => {
      if (action.type === 'requestSheet' && !trial.requireFaceAccount()) return false;
      return reference.dispatch(action);
    }} storageError={reference.storageError} supportError={app.wallet.error} onRetrySupport={() => app.wallet.retrySupportSave()}
    faceQuote={app.wallet.quote('face')} bodyQuote={app.wallet.quote('body')} job={reference.job}
    onBrowse={onBrowse} onBuyCredits={() => trial.open(9)} styleTitle={chosen?.title ?? null} styleCover={cover ?? null}
    onBack={() => {
      if (reference.job?.status === 'pending') { onBrowse(); return; }
      if (face.page === 17) reference.dismissBodyJob();
      face.back();
    }} onOpen={(page) => {
      if (page !== 14 || trial.requireFaceAccount()) face.open(page);
    }} pickPhoto={app.props.pickPhoto} onFinish={finish} onBodyDone={bodyDone} />;
}
