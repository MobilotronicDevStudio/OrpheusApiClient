import { ApiHttpVerb } from '@shared/models/api/apiHttpVerb'

export const verbColors: Record<ApiHttpVerb, string> = {
  [ApiHttpVerb.GET]: '#10b981',
  [ApiHttpVerb.POST]: '#3b82f6',
  [ApiHttpVerb.PUT]: '#f59e0b',
  [ApiHttpVerb.PATCH]: '#8b5cf6',
  [ApiHttpVerb.DELETE]: '#ef4444',
  [ApiHttpVerb.HEAD]: '#6b7280',
  [ApiHttpVerb.OPTIONS]: '#6b7280'
}
