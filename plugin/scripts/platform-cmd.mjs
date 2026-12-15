export function quoteShellArg(arg) {
  const s = String(arg ?? '');
  if (process.platform === 'win32') {
    return `"${s.replace(/"/g, '\\"')}"`;
  }
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function buildNodeScriptCmd(nodeExec, scriptPath, args = []) {
  const parts = [quoteShellArg(nodeExec), quoteShellArg(scriptPath), ...args.map(quoteShellArg)];
  if (process.platform === 'win32') {
    return `& ${parts.join(' ')}`;
  }
  return parts.join(' ');
}
