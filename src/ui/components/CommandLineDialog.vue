<script setup lang="ts">
/**
 * The orpheus command on the PATH, and the instructions that let coding
 * agents (Claude Code, Codex and the like) use it in a project.
 */
import { ref, watch } from 'vue'
import { NAlert, NButton, NCheckbox, NModal, NSpace, NSpin, NText, useThemeVars } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { IpcChannel } from '@shared/types/ipc'
import type { IpcResult } from '@shared/assistant/assistantSettings'
import type { AgentGuideWrite, CommandLineStatus } from '@shared/types/commandLine'
import { AGENT_GUIDE_FILES, type AgentGuideFile } from '@shared/common/agentGuide'

const { t } = useI18n()
const themeVars = useThemeVars()

const visible = defineModel<boolean>('show', { required: true })

const status = ref<CommandLineStatus>()
const busy = ref(false)
const error = ref('')
/** Set once the user installs, so the dialog can say what to do next. */
const justInstalled = ref(false)

const guideFiles = ref<AgentGuideFile[]>([...AGENT_GUIDE_FILES])
const guideBusy = ref(false)
const guideError = ref('')
const guideResult = ref<AgentGuideWrite>()

const invoke = <T,>(channel: IpcChannel, ...args: unknown[]) =>
  window.orpheus.ipc.invoke(channel, ...args) as Promise<IpcResult<T>>

async function act(channel: IpcChannel) {
  busy.value = true
  error.value = ''
  try {
    const result = await invoke<CommandLineStatus>(channel)
    if (result.ok) status.value = result.value
    else error.value = result.error
    return result.ok
  } finally {
    busy.value = false
  }
}

async function install() {
  if (await act(IpcChannel.COMMAND_LINE_INSTALL)) justInstalled.value = true
}

async function remove() {
  if (await act(IpcChannel.COMMAND_LINE_REMOVE)) justInstalled.value = false
}

function toggleFile(file: AgentGuideFile, checked: boolean) {
  guideFiles.value = AGENT_GUIDE_FILES.filter(f => (f === file ? checked : guideFiles.value.includes(f)))
}

async function writeGuide() {
  guideBusy.value = true
  guideError.value = ''
  try {
    const result = await invoke<AgentGuideWrite | null>(IpcChannel.COMMAND_LINE_WRITE_GUIDE, [...guideFiles.value])
    if (!result.ok) guideError.value = result.error
    else if (result.value) guideResult.value = result.value
  } finally {
    guideBusy.value = false
  }
}

watch(visible, shown => {
  if (!shown) return
  status.value = undefined
  error.value = ''
  guideError.value = ''
  guideResult.value = undefined
  void act(IpcChannel.COMMAND_LINE_STATUS)
}, { immediate: true })

const PROFILE_LINE = 'export PATH="$HOME/.local/bin:$PATH"'
</script>

<template>
  <n-modal
    v-model:show="visible"
    :title="t('commandLine.title')"
    preset="card"
    style="width: 600px"
  >
    <p class="intro">{{ t('commandLine.intro') }}</p>

    <section class="section">
      <h3>{{ t('commandLine.commandTitle') }}</h3>

      <n-space v-if="!status" align="center" :size="8">
        <n-spin size="small" />
        <n-text depth="3">{{ t('commandLine.checking') }}</n-text>
      </n-space>

      <template v-else>
        <n-alert v-if="status.unavailable" type="warning" :show-icon="false">
          {{ t(`commandLine.unavailable.${status.unavailable}`) }}
        </n-alert>
        <n-alert v-else-if="status.blockedBy" type="warning" :show-icon="false">
          {{ t('commandLine.blocked', { file: status.blockedBy }) }}
        </n-alert>

        <template v-if="status.installed">
          <p v-if="status.current">{{ t('commandLine.installedIn', { folder: status.folder }) }}</p>
          <p v-else>{{ t('commandLine.otherCopy', { folder: status.folder }) }}</p>

          <template v-if="status.current && !status.onPath">
            <p v-if="status.managesPath">{{ t('commandLine.notOnPath') }}</p>
            <template v-else>
              <p>{{ t('commandLine.addToProfile') }}</p>
              <pre class="code">{{ PROFILE_LINE }}</pre>
            </template>
          </template>
          <p v-if="status.current && justInstalled && (status.onPath || status.managesPath)" class="hint">
            {{ t('commandLine.newTerminal') }}
          </p>
        </template>
        <p v-else-if="!status.unavailable && !status.blockedBy">{{ t('commandLine.notInstalled') }}</p>

        <n-space :size="8" class="actions">
          <n-button
            v-if="!status.installed && !status.unavailable && !status.blockedBy"
            type="primary"
            size="small"
            :loading="busy"
            @click="install"
          >
            {{ t('commandLine.install') }}
          </n-button>
          <n-button v-if="status.installed && !status.current && !status.unavailable" size="small" :loading="busy" @click="install">
            {{ t('commandLine.useThisCopy') }}
          </n-button>
          <n-button
            v-if="status.installed && status.current && !status.onPath && status.managesPath"
            size="small"
            :loading="busy"
            @click="install"
          >
            {{ t('commandLine.addToPath') }}
          </n-button>
          <n-button v-if="status.installed" size="small" :disabled="busy" @click="remove">
            {{ t('commandLine.remove') }}
          </n-button>
        </n-space>
      </template>

      <n-alert v-if="error" type="error" :show-icon="false" class="message">{{ error }}</n-alert>
    </section>

    <section class="section">
      <h3>{{ t('commandLine.agentsTitle') }}</h3>
      <p>{{ t('commandLine.agentsIntro') }}</p>
      <div class="files">
        <n-checkbox
          v-for="file in AGENT_GUIDE_FILES"
          :key="file"
          :checked="guideFiles.includes(file)"
          @update:checked="(checked: boolean) => toggleFile(file, checked)"
        >
          {{ t(file === 'CLAUDE.md' ? 'commandLine.claudeFile' : 'commandLine.agentsFile', { file }) }}
        </n-checkbox>
      </div>
      <n-button size="small" class="actions" :disabled="!guideFiles.length" :loading="guideBusy" @click="writeGuide">
        {{ t('commandLine.chooseProject') }}
      </n-button>

      <div v-if="guideResult" class="message">
        <p>{{ t('commandLine.written', { folder: guideResult.folder }) }}</p>
        <ul>
          <li v-for="entry in guideResult.files" :key="entry.name">
            {{ t(`commandLine.change.${entry.change}`, { file: entry.name }) }}
          </li>
        </ul>
      </div>
      <n-alert v-if="guideError" type="error" :show-icon="false" class="message">{{ guideError }}</n-alert>
      <p class="hint">{{ t('commandLine.secretsHint') }}</p>
    </section>
  </n-modal>
</template>

<style scoped>
.intro {
  margin: 0 0 12px;
}

.section + .section {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid v-bind('themeVars.dividerColor');
}

.section h3 {
  margin: 0 0 8px;
  font-size: 14px;
  font-weight: 600;
}

.section p {
  margin: 0 0 8px;
}

.files {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.actions {
  margin-top: 10px;
}

.message {
  margin-top: 10px;
}

.message ul {
  margin: 0;
  padding-left: 20px;
}

.hint {
  margin-top: 10px !important;
  color: v-bind('themeVars.textColor3');
  font-size: 12px;
}

.code {
  margin: 0 0 8px;
  padding: 6px 8px;
  border-radius: 4px;
  background: v-bind('themeVars.actionColor');
  font-family: 'Cascadia Code', Consolas, monospace;
  font-size: 12px;
  user-select: all;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
