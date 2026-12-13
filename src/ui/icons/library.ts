import { h } from 'vue'
import type { GlobalIconConfig, GlobalComponentConfig } from 'naive-ui'
import {
  AttachIcon, CalendarIcon, CloseIcon, CollectionsIllustration,
  DownloadIcon, ErrorIcon, InfoIcon, RetryIcon, RotateLeftIcon, SendIcon,
  SuccessIcon, TimerIcon, DeleteIcon, WarningIcon, ZoomInIcon, ZoomOutIcon,
} from './index'

/** Public Naive UI overrides cover dialog, alert, input and image controls. */
export const libraryIcons: GlobalIconConfig = {
  attach: () => h(AttachIcon),
  cancel: () => h(ErrorIcon),
  clear: () => h(CloseIcon),
  close: () => h(CloseIcon),
  date: () => h(CalendarIcon),
  download: () => h(DownloadIcon),
  error: () => h(ErrorIcon),
  info: () => h(InfoIcon),
  retry: () => h(RetryIcon),
  success: () => h(SuccessIcon),
  time: () => h(TimerIcon),
  to: () => h(SendIcon),
  trash: () => h(DeleteIcon),
  warning: () => h(WarningIcon),
  rotateClockwise: () => h(RetryIcon),
  rotateCounterclockwise: () => h(RotateLeftIcon),
  zoomIn: () => h(ZoomInIcon),
  zoomOut: () => h(ZoomOutIcon),
}

export const libraryComponents: GlobalComponentConfig = {
  Empty: { renderIcon: () => h(CollectionsIllustration) },
}
