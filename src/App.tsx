import { useCallback, useEffect, useRef, useState } from 'react';
import { EphemeralView } from './components/EphemeralView';
import { LiveGameView } from './components/LiveGameView';
import { LoadProblem } from './components/LoadProblem';
import { Masthead } from './components/Masthead';
import { PersistentGameView } from './components/PersistentGameView';
import { ToastViewport } from './components/Toast';
import { useConfirmDialog } from './hooks/useConfirmDialog';
import { useRoute } from './hooks/useRoute';
import { useToast } from './hooks/useToast';
import { navigate } from './lib/routing';
import type { PersistedGameSnapshot } from './lib/types';

export default function App() {
  const route = useRoute();
  const { toasts, push: pushToast, dismiss: dismissToast } = useToast();
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const [hasResult, setHasResult] = useState(false);
  const resetRef = useRef<(() => void) | null>(null);
  /** The game just made here; its page opens with it instead of loading it again. */
  const madeRef = useRef<PersistedGameSnapshot | null>(null);
  const takeAlong = useCallback((game: PersistedGameSnapshot) => {
    madeRef.current = game;
  }, []);

  useEffect(() => {
    // Taken along once: the next visit loads what happened since.
    if (route.kind === 'game') madeRef.current = null;
    if (route.kind === 'live') document.title = 'Live table · settle.andrew.ee';
    else if (route.kind === 'invalid') document.title = 'Not found · settle.andrew.ee';
    else if (route.kind === 'home') document.title = 'settle.andrew.ee · poker night settlement';
  }, [route]);

  return (
    <>
      <Masthead
        onReset={() => (route.kind === 'home' ? resetRef.current?.() : navigate('/'))}
        showReset={route.kind !== 'home' || hasResult}
      />

      {route.kind === 'home' && (
        <EphemeralView
          registerReset={(reset) => {
            resetRef.current = reset;
          }}
          onResultChange={setHasResult}
          onShared={takeAlong}
          pushToast={pushToast}
        />
      )}

      {route.kind === 'game' && (
        <PersistentGameView
          key={route.id}
          gameId={route.id}
          initialGame={madeRef.current}
          pushToast={pushToast}
          confirm={confirm}
        />
      )}

      {route.kind === 'live' && (
        <LiveGameView
          key={route.id}
          gameId={route.id}
          onFinished={takeAlong}
          pushToast={pushToast}
          confirm={confirm}
        />
      )}

      {route.kind === 'invalid' && (
        <LoadProblem
          missing
          invalid
          what={route.what}
          message={null}
          onRetry={async () => undefined}
          onStart={() => navigate('/')}
        />
      )}

      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
      {confirmDialog}
    </>
  );
}
