import { ApiRequest } from '@shared/models/api/apiRequest';
import { Dictionary } from '@shared/common/dictionary';
import type { ApiRequestScript } from '@shared/models/api/apiRequestScript';

export function setScript(request: ApiRequest, scripts: Partial<ApiRequestScript>, name = request.SelectedScriptVersion || 'Default'): void {
    request.Script ??= new Dictionary<string, ApiRequestScript>();
    const current = request.Script.get(name) ?? { name, preRequestScript: '', postRequestScript: '' };
    request.Script.set(name, { ...current, ...scripts, name });
    if (!request.SelectedScriptVersion) request.SelectedScriptVersion = name;
}
