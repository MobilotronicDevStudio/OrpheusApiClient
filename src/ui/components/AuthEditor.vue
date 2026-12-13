<script setup lang="ts">
import { ChevronDownIcon } from '../icons'
/**
 * Editor for one {@link AuthConfig}, shared by requests, folders, and collections.
 *
 * Switching auth type keeps a draft of every type the user has touched, so
 * flipping to Bearer to check something and back does not wipe the Basic
 * credentials that were already entered.
 */
import { ref, computed, watch } from 'vue'
import {
  NForm, NFormItem, NSelect, NInput, NSwitch, NAlert, NRadioGroup, NRadio,
  NSpace, NText, NButton
} from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { ApiAuthType } from '@shared/models/api/apiAuthType'
import {
  InheritAuthConfig, NoneAuthConfig, BasicAuthConfig, BearerAuthConfig,
  ApiKeyAuthConfig, NtlmAuthConfig, OAuth2AuthConfig,
  type AuthConfig
} from '@shared/authentication/authConfig'
import { OAuth2GrantType, OAuth2ClientAuthentication } from '@shared/authentication/authCommon'
import { ValueOrVariable } from '@shared/common/valueOrVariable'

const { t } = useI18n()

const props = withDefaults(defineProps<{
  config: AuthConfig
  /** Offer "Inherit from parent": false at the collection root, which has no parent. */
  allowInherit?: boolean
  /**
   * What inheriting currently resolves to, shown while the type is Inherit.
   * Absent means nothing up the chain configures auth.
   */
  inheritedFrom?: string | null
}>(), {
  allowInherit: true,
  inheritedFrom: null
})

const emit = defineEmits<{
  (e: 'update:config', config: AuthConfig): void
}>()

const drafts = ref<Partial<Record<ApiAuthType, AuthConfig>>>({})

watch(
  () => props.config,
  config => {
    if (config) drafts.value[config.type] = config
  },
  { immediate: true, deep: true }
)

const authType = computed({
  get: () => props.config?.type ?? ApiAuthType.NONE,
  set: (type: ApiAuthType) => emit('update:config', drafts.value[type] ?? defaultConfig(type))
})

function defaultConfig(type: ApiAuthType): AuthConfig {
  switch (type) {
    case ApiAuthType.INHERIT: return new InheritAuthConfig()
    case ApiAuthType.BASIC: return new BasicAuthConfig()
    case ApiAuthType.BEARER: return new BearerAuthConfig()
    case ApiAuthType.APIKEY: return new ApiKeyAuthConfig()
    case ApiAuthType.NTLM: return new NtlmAuthConfig()
    case ApiAuthType.OAUTH2: return new OAuth2AuthConfig()
    default: return new NoneAuthConfig()
  }
}

const typeOptions = computed(() => {
  const options = [
    { label: t('auth.none'), value: ApiAuthType.NONE },
    { label: t('auth.basic'), value: ApiAuthType.BASIC },
    { label: t('auth.bearer'), value: ApiAuthType.BEARER },
    { label: t('auth.apiKey'), value: ApiAuthType.APIKEY },
    { label: t('auth.ntlm'), value: ApiAuthType.NTLM },
    { label: t('auth.oauth2'), value: ApiAuthType.OAUTH2 }
  ]

  if (props.allowInherit) {
    options.unshift({ label: t('auth.inherit'), value: ApiAuthType.INHERIT })
  }

  return options
})

const grantOptions = computed(() => [
  { label: t('auth.grantAuthorizationCode'), value: OAuth2GrantType.AUTHORIZATION_CODE },
  { label: t('auth.grantClientCredentials'), value: OAuth2GrantType.CLIENT_CREDENTIALS },
  { label: t('auth.grantPassword'), value: OAuth2GrantType.PASSWORD },
  { label: t('auth.grantImplicit'), value: OAuth2GrantType.IMPLICIT }
])

// Typed views of the current config, so the template stays free of casts.
const basic = computed(() => props.config as BasicAuthConfig)
const bearer = computed(() => props.config as BearerAuthConfig)
const apiKey = computed(() => props.config as ApiKeyAuthConfig)
const ntlm = computed(() => props.config as NtlmAuthConfig)
const oauth = computed(() => props.config as OAuth2AuthConfig)

/**
 * Two-way binding for a `ValueOrVariable` field.
 *
 * The editor works in plain strings: a value containing `{{name}}` is resolved
 * at send time anyway, so there is no need to expose the literal/variable
 * distinction as separate controls.
 */
function valueField(owner: () => any, key: string) {
  return computed({
    get: () => {
      const field = owner()?.[key] as ValueOrVariable | undefined
      return field?.value ?? field?.variableName ?? ''
    },
    set: (next: string) => {
      const target = owner()
      if (target) target[key] = ValueOrVariable.fromValue(next)
    }
  })
}

const basicUsername = valueField(() => basic.value, 'username')
const basicPassword = valueField(() => basic.value, 'password')
const bearerToken = valueField(() => bearer.value, 'token')
const apiKeyValue = valueField(() => apiKey.value, 'key')
const apiKeyHeader = valueField(() => apiKey.value, 'headerName')
const ntlmUsername = valueField(() => ntlm.value, 'username')
const ntlmPassword = valueField(() => ntlm.value, 'password')
const ntlmDomain = valueField(() => ntlm.value, 'domain')
const oauthAuthorizationUrl = valueField(() => oauth.value, 'authorizationUrl')
const oauthTokenUrl = valueField(() => oauth.value, 'tokenUrl')
const oauthRedirectUri = valueField(() => oauth.value, 'redirectUri')
const oauthClientId = valueField(() => oauth.value, 'clientId')
const oauthClientSecret = valueField(() => oauth.value, 'clientSecret')
const oauthScope = valueField(() => oauth.value, 'scope')
const oauthUsername = valueField(() => oauth.value, 'username')
const oauthPassword = valueField(() => oauth.value, 'password')

const isInteractiveGrant = computed(() =>
  oauth.value?.grantType === OAuth2GrantType.AUTHORIZATION_CODE ||
  oauth.value?.grantType === OAuth2GrantType.IMPLICIT
)

const tokenStatus = computed(() => {
  const token = oauth.value?.token
  if (!token?.accessToken) return t('auth.tokenNone')
  if (token.expiresAt === undefined) return t('auth.tokenActive')
  if (token.expiresAt <= Date.now()) return t('auth.tokenExpired')
  return t('auth.tokenValidUntil', { time: new Date(token.expiresAt).toLocaleString() })
})

/** Discards the cached token so the next send re-runs the grant. */
function clearToken() {
  if (oauth.value) oauth.value.token = undefined
}
</script>

<template>
  <n-form label-placement="top" size="small">
    <n-form-item :label="t('auth.type')">
      <n-select
        v-model:value="authType"
        :options="typeOptions"
        :aria-label="t('tooltips.selectAuthType')"
      ><template #arrow><ChevronDownIcon /></template></n-select>
    </n-form-item>

    <!-- Inherit: nothing to configure, but the user should see what they get. -->
    <n-alert
      v-if="authType === ApiAuthType.INHERIT"
      type="info"
      :bordered="false"
      :show-icon="false"
      style="margin-bottom: 12px"
    >
      {{ inheritedFrom ? t('auth.inheritedFrom', { source: inheritedFrom }) : t('auth.inheritedNone') }}
    </n-alert>

    <template v-if="authType === ApiAuthType.BASIC">
      <n-form-item :label="t('auth.username')">
        <n-input v-model:value="basicUsername" :placeholder="t('auth.username')" />
      </n-form-item>
      <n-form-item :label="t('auth.password')">
        <n-input v-model:value="basicPassword" type="password" show-password-on="click" :placeholder="t('auth.password')" />
      </n-form-item>
    </template>

    <template v-if="authType === ApiAuthType.BEARER">
      <n-form-item :label="t('auth.token')">
        <n-input v-model:value="bearerToken" type="password" show-password-on="click" :placeholder="t('auth.token')" />
      </n-form-item>
    </template>

    <template v-if="authType === ApiAuthType.APIKEY">
      <n-form-item :label="t('auth.key')">
        <n-input v-model:value="apiKeyValue" type="password" show-password-on="click" :placeholder="t('auth.key')" />
      </n-form-item>
      <n-form-item :label="t('auth.headerName')">
        <n-input v-model:value="apiKeyHeader" :placeholder="t('auth.headerName')" />
      </n-form-item>
    </template>

    <template v-if="authType === ApiAuthType.NTLM">
      <n-form-item :label="t('auth.username')">
        <n-input v-model:value="ntlmUsername" :placeholder="t('auth.username')" />
      </n-form-item>
      <n-form-item :label="t('auth.password')">
        <n-input v-model:value="ntlmPassword" type="password" show-password-on="click" :placeholder="t('auth.password')" />
      </n-form-item>
      <n-form-item :label="t('auth.domain')">
        <n-input v-model:value="ntlmDomain" :placeholder="t('auth.domain')" />
      </n-form-item>
    </template>

    <template v-if="authType === ApiAuthType.OAUTH2">
      <n-form-item :label="t('auth.grantType')">
        <n-select v-model:value="oauth.grantType" :options="grantOptions" ><template #arrow><ChevronDownIcon /></template></n-select>
      </n-form-item>

      <n-form-item v-if="isInteractiveGrant" :label="t('auth.authorizationUrl')">
        <n-input v-model:value="oauthAuthorizationUrl" placeholder="https://provider.example.com/authorize" />
      </n-form-item>

      <n-form-item v-if="oauth.grantType !== OAuth2GrantType.IMPLICIT" :label="t('auth.tokenUrl')">
        <n-input v-model:value="oauthTokenUrl" placeholder="https://provider.example.com/token" />
      </n-form-item>

      <n-form-item v-if="isInteractiveGrant" :label="t('auth.redirectUri')">
        <n-input v-model:value="oauthRedirectUri" placeholder="http://localhost:8888/callback" />
      </n-form-item>

      <n-form-item :label="t('auth.clientId')">
        <n-input v-model:value="oauthClientId" :placeholder="t('auth.clientId')" />
      </n-form-item>

      <n-form-item v-if="oauth.grantType !== OAuth2GrantType.IMPLICIT" :label="t('auth.clientSecret')">
        <n-input v-model:value="oauthClientSecret" type="password" show-password-on="click" :placeholder="t('auth.clientSecret')" />
      </n-form-item>

      <template v-if="oauth.grantType === OAuth2GrantType.PASSWORD">
        <n-form-item :label="t('auth.username')">
          <n-input v-model:value="oauthUsername" :placeholder="t('auth.username')" />
        </n-form-item>
        <n-form-item :label="t('auth.password')">
          <n-input v-model:value="oauthPassword" type="password" show-password-on="click" :placeholder="t('auth.password')" />
        </n-form-item>
      </template>

      <n-form-item :label="t('auth.scope')">
        <n-input v-model:value="oauthScope" placeholder="openid profile" />
      </n-form-item>

      <n-form-item
        v-if="oauth.grantType === OAuth2GrantType.AUTHORIZATION_CODE"
        :label="t('auth.usePkce')"
      >
        <n-switch v-model:value="oauth.usePkce" />
      </n-form-item>

      <n-form-item
        v-if="oauth.grantType !== OAuth2GrantType.IMPLICIT"
        :label="t('auth.clientAuthentication')"
      >
        <n-radio-group v-model:value="oauth.clientAuthentication">
          <n-space>
            <n-radio :value="OAuth2ClientAuthentication.HEADER">{{ t('auth.clientAuthHeader') }}</n-radio>
            <n-radio :value="OAuth2ClientAuthentication.BODY">{{ t('auth.clientAuthBody') }}</n-radio>
          </n-space>
        </n-radio-group>
      </n-form-item>

      <n-form-item :label="t('auth.token')">
        <n-space vertical size="small" style="width: 100%">
          <n-text depth="3" style="font-size: 12px">{{ tokenStatus }}</n-text>
          <n-space>
            <n-button size="tiny" :disabled="!oauth.token?.accessToken" @click="clearToken">
              {{ t('auth.clearToken') }}
            </n-button>
          </n-space>
        </n-space>
      </n-form-item>
    </template>
  </n-form>
</template>
