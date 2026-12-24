import {
  AlertTriangle,
  Check,
  Clipboard,
  MoreHorizontal,
  Power,
  PowerOff,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react';

import { IconButton } from './ui/button';
import { Menu, MenuItem, MenuSeparator } from './ui/menu';
import { useAgentActions } from '@/hooks/useAgentActions';

/**
 * What can be done with an agent, behind the ⋯ in its header. What each does, and when
 * it asks first, is in `useAgentActions`, shared with the Profile page's own buttons.
 */
export default function AgentActionsMenu() {
  const {
    agent,
    enabled,
    toggling,
    copyingDiagnostics,
    diagnosticsCopied,
    providerAction,
    restartBlocked,
    toggleEnabled,
    requestDisable,
    copyDiagnostics,
    confirmRotateSession,
    confirmRestart,
    confirmRemove,
    goToProviderSettings,
    modal,
  } = useAgentActions();
  if (!agent) return null;

  return (
    <>
      <Menu className="max-w-72" trigger={<IconButton icon={MoreHorizontal} label="More actions" />}>
        {enabled ? (
          // Never greyed out while the agent works: the click says what has to happen first.
          <MenuItem icon={PowerOff} disabled={toggling} onClick={requestDisable}>
            {toggling ? 'Disabling…' : 'Disable'}
          </MenuItem>
        ) : (
          <MenuItem icon={Power} disabled={toggling} onClick={() => void toggleEnabled(true)}>
            {toggling ? 'Enabling…' : 'Enable'}
          </MenuItem>
        )}
        <MenuItem icon={RotateCcw} onClick={confirmRotateSession}>
          Rotate session
        </MenuItem>
        {/* A restart doesn't help with an account, a quota or a provider that is down. */}
        {providerAction ? (
          <MenuItem icon={AlertTriangle} note={providerAction.description} onClick={goToProviderSettings}>
            {providerAction.label}
          </MenuItem>
        ) : (
          !restartBlocked && (
            <MenuItem
              icon={RefreshCw}
              disabled={!enabled}
              title={enabled ? undefined : 'Enable this agent before restarting.'}
              onClick={confirmRestart}
            >
              Restart agent
            </MenuItem>
          )
        )}
        <MenuItem
          icon={diagnosticsCopied ? Check : Clipboard}
          keepOpen
          disabled={copyingDiagnostics}
          onClick={() => void copyDiagnostics()}
        >
          {diagnosticsCopied ? 'Copied' : 'Copy diagnostics'}
        </MenuItem>
        <MenuSeparator />
        <MenuItem icon={Trash2} tone="danger" onClick={confirmRemove}>
          Remove agent
        </MenuItem>
      </Menu>
      {modal}
    </>
  );
}
