export type ToolRisk = 'safe' | 'approval_required';
export type OmuxTool = { id: string; name: string; description: string; risk: ToolRisk; enabled: boolean };

export const toolRegistry: OmuxTool[] = [
  { id: 'web_search', name: 'Web Search', description: 'Search the web and return cited sources.', risk: 'safe', enabled: true },
  { id: 'file_reader', name: 'File Reader', description: 'Read user-approved files from private storage.', risk: 'safe', enabled: true },
  { id: 'create_calendar_event', name: 'Create Calendar Event', description: 'Create an event in a connected calendar.', risk: 'approval_required', enabled: false },
  { id: 'send_email', name: 'Send Email', description: 'Send an email to a chosen recipient.', risk: 'approval_required', enabled: false },
  { id: 'run_code', name: 'Run Code', description: 'Execute code in a restricted sandbox.', risk: 'approval_required', enabled: false },
];

export function toolRequiresApproval(toolId: string) { return toolRegistry.find(tool => tool.id === toolId)?.risk === 'approval_required'; }
