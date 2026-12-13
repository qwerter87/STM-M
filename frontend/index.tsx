import { definePlugin, usePluginConfig } from 'millennium';
import { useEffect, useState } from 'react';

type StatusItem = {
  label: string;
  value: string;
};

// Parse STM system status into individual values.
function parseStatus(output: string): StatusItem[] {
  const visibleLabels = [
    'Architecture',
    'Latest Snapshot',
    'Universal Wrapper',
  ];

  // PATH Precedence marks another entry but is intentionally hidden.
  const allLabels = [
    ...visibleLabels,
    'PATH Precedence',
  ];

  const lines = output
    .split('\n')
    .map(line => line.replace(/^[|+ ]+|[|+ ]+$/g, '').trim());

  const items: StatusItem[] = [];

  for (let i = 0; i < lines.length; i++) {
    const label = visibleLabels.find(l => lines[i].startsWith(l));

    if (!label) continue;

    let value = lines[i].slice(label.length).trim();
    let j = i + 1;

    while (j < lines.length) {
      const next = lines[j];

      if (
        allLabels.some(l => next.startsWith(l)) ||
        !next ||
        next.startsWith('-') ||
        next.startsWith('+')
      ) {
        break;
      }

      value += ' ' + next;
      j++;
    }

    items.push({
      label,
      value: value.trim() || 'Unknown',
    });

    i = j - 1;
  }

  return items;
}

// Assign colors to system status values.
function getStatusColor(value: string): string {
  const lower = value.toLowerCase();

  if (
    lower.includes('warning') ||
    lower.includes('missing')
  ) {
    return '#e0a458';
  }

  if (
    lower.includes('active') ||
    lower.includes('ok') ||
    lower.includes('x86_64')
  ) {
    return '#75c991';
  }

  return 'var(--text-color)';
}

// Extract a clean version number from STM terminal output.
function parseVersion(output: string): string {
  const match = output.match(
    /\bv?(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)\b/
  );

  return match ? `v${match[1]}` : 'Unknown';
}

// Compare installed and latest semantic versions.
function isNewerVersion(
  installed: string,
  latest: string
): boolean {
  const parse = (version: string): number[] => {
    const clean = version
      .replace(/^v/i, '')
      .split(/[+-]/, 1)[0];

    return clean.split('.').map(part =>
      Number.parseInt(part, 10)
    );
  };

  const installedParts = parse(installed);
  const latestParts = parse(latest);

  for (let i = 0; i < 3; i++) {
    const installedPart = installedParts[i];
    const latestPart = latestParts[i];

    if (
      !Number.isFinite(installedPart) ||
      !Number.isFinite(latestPart)
    ) {
      return false;
    }

    if (latestPart > installedPart) return true;
    if (latestPart < installedPart) return false;
  }

  return false;
}

// Inline SVG icons (no external icon font needed).
const Icon = ({ path, size = 18 }: { path: string; size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    style={{ flexShrink: 0 }}
  >
    <path d={path} />
  </svg>
);

const icons = {
  refresh:
    'M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6',
  download:
    'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4 M7 10l5 5 5-5 M12 15V3',
  activity:
    'M22 12h-4l-3 9L9 3l-3 9H2',
  fileText:
    'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M16 13H8 M16 17H8 M10 9H8',
  clipboard:
    'M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2 M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z',
  terminal:
    'M4 17l6-6-6-6 M12 19h8',
};

// Panel theme colors (LuaTools-inspired).
const theme = {
  panelBg: '#0d1b2a',
  panelBorder: '#1b4965',
  cardBg: '#112236',
  cardBorder: '#1b4965',
  cardHover: '#16324f',
  accent: '#61a5c2',
  accentBright: '#89c2d9',
  textDim: 'rgba(202, 240, 248, 0.6)',
  green: '#75c991',
  red: '#e58b8b',
  orange: '#e0a458',
};

// Header icon button.
const IconButton = ({
  icon,
  label,
  onClick,
  disabled,
}: {
  icon: string;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) => (
  <button
    title={label}
    onClick={onClick}
    disabled={disabled}
    style={{
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: '38px',
      height: '38px',
      borderRadius: '10px',
      border: `1px solid ${theme.panelBorder}`,
      background: theme.cardBg,
      color: disabled ? theme.textDim : theme.accentBright,
      cursor: disabled ? 'default' : 'pointer',
      opacity: disabled ? 0.5 : 1,
    }}
  >
    <Icon path={icon} />
  </button>
);

// Action card button.
const ActionCard = ({
  icon,
  label,
  sublabel,
  onClick,
  busy,
}: {
  icon: string;
  label: string;
  sublabel?: string;
  onClick: () => void;
  busy?: boolean;
}) => (
  <button
    onClick={onClick}
    disabled={busy}
    style={{
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      gap: '10px',
      padding: '20px 16px',
      borderRadius: '12px',
      border: `1px solid ${theme.cardBorder}`,
      background: theme.cardBg,
      color: 'var(--text-color)',
      cursor: busy ? 'default' : 'pointer',
      opacity: busy ? 0.6 : 1,
      transition: 'background 0.15s ease',
    }}
    onMouseEnter={e => {
      if (!busy) {
        (e.currentTarget as HTMLButtonElement).style.background =
          theme.cardHover;
      }
    }}
    onMouseLeave={e => {
      (e.currentTarget as HTMLButtonElement).style.background =
        theme.cardBg;
    }}
  >
    <span style={{ color: theme.accentBright }}>
      <Icon path={icon} size={24} />
    </span>

    <span style={{ fontWeight: 600, fontSize: '14px' }}>
      {busy ? 'Working...' : label}
    </span>

    {sublabel && (
      <span style={{
        fontSize: '12px',
        color: theme.textDim,
        textAlign: 'center',
      }}>
        {sublabel}
      </span>
    )}
  </button>
);

// Full-width action button.
const WideButton = ({
  icon,
  label,
  onClick,
  busy,
  primary,
}: {
  icon: string;
  label: string;
  onClick: () => void;
  busy?: boolean;
  primary?: boolean;
}) => (
  <button
    onClick={onClick}
    disabled={busy}
    style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      gap: '10px',
      width: '100%',
      padding: '14px',
      borderRadius: '12px',
      border: `1px solid ${primary ? theme.accent : theme.cardBorder}`,
      background: primary
        ? 'rgba(97, 165, 194, 0.15)'
        : theme.cardBg,
      color: primary ? theme.accentBright : 'var(--text-color)',
      fontWeight: 600,
      fontSize: '14px',
      cursor: busy ? 'default' : 'pointer',
      opacity: busy ? 0.6 : 1,
    }}
  >
    <Icon path={icon} />

    {busy ? 'Working...' : label}
  </button>
);

const Dashboard = () => {
  // Installed STM version.
  const [version] =
    usePluginConfig<string>('stm_version_output');

  const [versionResult] =
    usePluginConfig<string>('stm_version_result');

  // Latest STM version.
  const [latestVersion] =
    usePluginConfig<string>('stm_latest_version_output');

  const [latestVersionResult] =
    usePluginConfig<string>('stm_latest_version_result');

  const [, setLatestVersionRequest] =
    usePluginConfig<string>('stm_latest_version_request');

  // STM update.
  const [, setUpdateRequest] =
    usePluginConfig<string>('stm_update_request');

  const [updateOutput, setUpdateOutput] =
    usePluginConfig<string>('stm_update_output');

  const [updateResult, setUpdateResult] =
    usePluginConfig<string>('stm_update_result');

  // System status.
  const [, setStatusRequest] =
    usePluginConfig<string>('stm_status_request');

  const [statusOutput, setStatusOutput] =
    usePluginConfig<string>('stm_status_output');

  const [statusResult, setStatusResult] =
    usePluginConfig<string>('stm_status_result');

  // Recent logs.
  const [, setLogsRequest] =
    usePluginConfig<string>('stm_logs_request');

  const [logsOutput, setLogsOutput] =
    usePluginConfig<string>('stm_logs_output');

  const [logsResult, setLogsResult] =
    usePluginConfig<string>('stm_logs_result');

  // Support report.
  const [, setReportRequest] =
    usePluginConfig<string>('stm_report_request');

  const [reportOutput, setReportOutput] =
    usePluginConfig<string>('stm_report_output');

  const [reportResult, setReportResult] =
    usePluginConfig<string>('stm_report_result');

  // Which output panel is expanded.
  const [expandedPanel, setExpandedPanel] =
    useState<'update' | 'status' | 'logs' | 'report' | null>(null);

  // Clean version strings.
  const cleanVersion = version
    ? parseVersion(version)
    : 'Unknown';

  const cleanLatestVersion = latestVersion
    ? parseVersion(latestVersion)
    : 'Unknown';

  // Update availability.
  const updateAvailable =
    versionResult === 'success' &&
    latestVersionResult === 'success' &&
    cleanVersion !== 'Unknown' &&
    cleanLatestVersion !== 'Unknown' &&
    isNewerVersion(cleanVersion, cleanLatestVersion);

  const updating = updateResult === 'running';
  const checkingStatus = statusResult === 'running';
  const loadingLogs = logsResult === 'running';
  const generatingReport = reportResult === 'running';

  const items = statusOutput
    ? parseStatus(statusOutput)
    : [];

  // Check for the latest STM version on startup and every 15 seconds.
  useEffect(() => {
    const checkLatestVersion = () => {
      setLatestVersionRequest(Date.now().toString());
    };

    checkLatestVersion();

    const interval = window.setInterval(
      checkLatestVersion,
      15 * 1000
    );

    return () => window.clearInterval(interval);
  }, []);

  // Request STM update.
  const updateSTM = () => {
    setUpdateOutput('');
    setUpdateResult('running');
    setExpandedPanel('update');
    setUpdateRequest(Date.now().toString());
  };

  // Request system status.
  const checkStatus = () => {
    setStatusOutput('');
    setStatusResult('running');
    setExpandedPanel('status');
    setStatusRequest(Date.now().toString());
  };

  // Request recent logs.
  const fetchLogs = () => {
    setLogsOutput('');
    setLogsResult('running');
    setExpandedPanel('logs');
    setLogsRequest(Date.now().toString());
  };

  // Generate support report.
  const generateReport = () => {
    setReportOutput('');
    setReportResult('running');
    setExpandedPanel('report');
    setReportRequest(Date.now().toString());
  };

  // Refresh everything.
  const refreshAll = () => {
    checkStatus();
    setLatestVersionRequest(Date.now().toString());
  };

  // Output panel content for the expanded section.
  const renderOutputPanel = () => {
    if (!expandedPanel) return null;

    const configs = {
      update: {
        title: 'Update output',
        output: updateOutput,
        result: updateResult,
      },
      status: {
        title: 'Status output',
        output: statusOutput,
        result: statusResult,
      },
      logs: {
        title: 'Recent logs',
        output: logsOutput,
        result: logsResult,
      },
      report: {
        title: 'Report output',
        output: reportOutput,
        result: reportResult,
      },
    };

    const config = configs[expandedPanel];

    return (
      <div style={{
        marginTop: '20px',
        borderRadius: '12px',
        border: `1px solid ${theme.cardBorder}`,
        background: theme.cardBg,
        overflow: 'hidden',
      }}>
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '12px 16px',
          borderBottom: `1px solid ${theme.cardBorder}`,
        }}>
          <span style={{
            fontWeight: 600,
            fontSize: '14px',
            color: theme.accentBright,
          }}>
            {config.title}
          </span>

          <button
            onClick={() => setExpandedPanel(null)}
            style={{
              background: 'none',
              border: 'none',
              color: theme.textDim,
              cursor: 'pointer',
              fontSize: '18px',
              lineHeight: 1,
              padding: '2px 6px',
            }}
          >
            ×
          </button>
        </div>

        {config.result === 'running' && (
          <p style={{
            padding: '16px',
            margin: 0,
            color: theme.textDim,
          }}>
            Working...
          </p>
        )}

        {config.output && (
          <pre style={{
            margin: 0,
            padding: '16px',
            whiteSpace: 'pre',
            overflowX: 'auto',
            maxHeight: '400px',
            fontSize: '13px',
            lineHeight: '1.5',
            color: 'var(--text-color)',
          }}>
            {config.output}
          </pre>
        )}

        {!config.output && config.result !== 'running' && (
          <p style={{
            padding: '16px',
            margin: 0,
            color: theme.textDim,
          }}>
            No output yet.
          </p>
        )}
      </div>
    );
  };

  return (
    <div style={{
      padding: '24px',
      maxWidth: '900px',
      color: 'var(--text-color)',
    }}>

      {/* MAIN PANEL */}
      <div style={{
        borderRadius: '16px',
        border: `1px solid ${theme.panelBorder}`,
        background: theme.panelBg,
        boxShadow: '0 8px 32px rgba(0, 0, 0, 0.4)',
        overflow: 'hidden',
      }}>

        {/* HEADER */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '16px 20px',
          borderBottom: `1px solid ${theme.panelBorder}`,
        }}>
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
          }}>
            {/* STM logo mark */}
            <div style={{
              width: '36px',
              height: '36px',
              borderRadius: '10px',
              background: 'linear-gradient(135deg, #61a5c2, #1b4965)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontWeight: 800,
              fontSize: '13px',
              color: '#caf0f8',
            }}>
              STM
            </div>

            <div>
              <h1 style={{
                margin: 0,
                fontSize: '20px',
                fontWeight: 700,
              }}>
                STM · Menu
              </h1>

              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                marginTop: '4px',
              }}>
                {/* Installed version badge */}
                <span style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  padding: '2px 8px',
                  borderRadius: '10px',
                  fontSize: '12px',
                  fontWeight: 600,
                  background: versionResult === 'success'
                    ? 'rgba(117, 201, 145, 0.15)'
                    : 'rgba(229, 139, 139, 0.15)',
                  color: versionResult === 'success'
                    ? theme.green
                    : theme.red,
                }}>
                  {versionResult === 'success'
                    ? cleanVersion
                    : 'Unavailable'}
                </span>

                {/* Latest version badge */}
                <span style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  padding: '2px 8px',
                  borderRadius: '10px',
                  fontSize: '12px',
                  fontWeight: 600,
                  background: updateAvailable
                    ? 'rgba(224, 164, 88, 0.15)'
                    : latestVersionResult === 'success'
                      ? 'rgba(117, 201, 145, 0.15)'
                      : 'rgba(202, 240, 248, 0.1)',
                  color: updateAvailable
                    ? theme.orange
                    : latestVersionResult === 'success'
                      ? theme.green
                      : theme.textDim,
                }}>
                  {latestVersionResult === 'success'
                    ? updateAvailable
                      ? `${cleanLatestVersion} available`
                      : `Latest ${cleanLatestVersion}`
                    : 'Checking...'}
                </span>
              </div>
            </div>
          </div>

          {/* Header icon buttons */}
          <div style={{
            display: 'flex',
            gap: '8px',
          }}>
            <IconButton
              icon={icons.refresh}
              label="Refresh status"
              onClick={refreshAll}
              disabled={checkingStatus}
            />

            <IconButton
              icon={icons.terminal}
              label="Recent logs"
              onClick={fetchLogs}
              disabled={loadingLogs}
            />

            <IconButton
              icon={icons.clipboard}
              label="Support report"
              onClick={generateReport}
              disabled={generatingReport}
            />
          </div>
        </div>

        {/* BODY */}
        <div style={{ padding: '20px' }}>

          {/* Update button (full width, prominent when available) */}
          <WideButton
            icon={icons.download}
            label={updateAvailable
              ? `Update to ${cleanLatestVersion}`
              : 'Update STM'}
            onClick={updateSTM}
            busy={updating}
            primary={updateAvailable}
          />

          {/* Action cards grid */}
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: '12px',
            marginTop: '16px',
          }}>
            <ActionCard
              icon={icons.activity}
              label="System Status"
              sublabel="Doctor check"
              onClick={checkStatus}
              busy={checkingStatus}
            />

            <ActionCard
              icon={icons.fileText}
              label="Recent Logs"
              sublabel="Last 50 lines"
              onClick={fetchLogs}
              busy={loadingLogs}
            />

            <ActionCard
              icon={icons.clipboard}
              label="Support Report"
              sublabel="Generate bundle"
              onClick={generateReport}
              busy={generatingReport}
            />
          </div>

          {/* Parsed status cards (shown after a status check) */}
          {statusResult === 'success' && items.length > 0 && (
            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
              gap: '12px',
              marginTop: '16px',
            }}>
              {items.map(item => (
                <div
                  key={item.label}
                  style={{
                    padding: '14px 16px',
                    borderRadius: '12px',
                    border: `1px solid ${theme.cardBorder}`,
                    background: theme.cardBg,
                    minWidth: 0,
                  }}
                >
                  <div style={{
                    fontSize: '12px',
                    color: theme.textDim,
                    marginBottom: '6px',
                  }}>
                    {item.label}
                  </div>

                  <div style={{
                    fontWeight: 600,
                    fontSize: '14px',
                    overflowWrap: 'anywhere',
                    color: getStatusColor(item.value),
                  }}>
                    {item.value}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Expandable output panel */}
          {renderOutputPanel()}
        </div>
      </div>

      {/* Footer hint */}
      <p style={{
        marginTop: '12px',
        fontSize: '12px',
        color: theme.textDim,
        textAlign: 'center',
      }}>
        Steam Tool Manager integration · STM-M v0.6
      </p>
    </div>
  );
};

export default definePlugin(() => ({
  title: 'STM-M',
  icon: <span>STM</span>,
  content: <Dashboard />,
}));