// A data chunk (army data, search index) that failed to load, with a way to
// try again instead of "Loading…" forever, and for an army data version
// other than the player's own Latest a way back (ArmyNotice.jsx): to the
// Latest, or from a link's version to the one chosen in Settings.
import {useT} from './i18n.jsx';

/**
 * @param {{what: string, onRetry: () => void, back?: {label: string, onClick: (e: import('react').MouseEvent<HTMLButtonElement>) => void}, className?: string}} props
 */
export default function LoadFailed({what, onRetry, back, className = 'note'}) {
  const t = useT();
  return (
    <div className={className} role="alert">
      {t('load.failed', {what})}{' '}
      <button type="button" className="link-btn" onClick={onRetry}>{t('load.retry')}</button>
      {back && <>{' · '}<button type="button" className="link-btn" onClick={back.onClick}>{back.label}</button></>}
    </div>
  );
}
