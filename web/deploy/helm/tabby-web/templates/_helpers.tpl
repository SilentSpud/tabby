{{- define "tabby-web.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "tabby-web.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{- define "tabby-web.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" }}
{{ include "tabby-web.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{- define "tabby-web.selectorLabels" -}}
app.kubernetes.io/name: {{ include "tabby-web.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "tabby-web.gatewayName" -}}
{{- printf "%s-gateway" (include "tabby-web.fullname" . | trunc 55 | trimSuffix "-") }}
{{- end }}

{{/* A name of its own, or the web Service would select the gateway's pods too */}}
{{- define "tabby-web.gatewaySelectorLabels" -}}
app.kubernetes.io/name: {{ printf "%s-gateway" (include "tabby-web.name" . | trunc 55 | trimSuffix "-") }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "tabby-web.gatewayLabels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" }}
{{ include "tabby-web.gatewaySelectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{- define "tabby-web.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}
{{- default (include "tabby-web.fullname" .) .Values.serviceAccount.name }}
{{- else }}
{{- default "default" .Values.serviceAccount.name }}
{{- end }}
{{- end }}

{{- define "tabby-web.image" -}}
{{- $tag := default .Chart.AppVersion .Values.image.tag }}
{{- if .Values.image.digest }}
{{- printf "%s@%s" .Values.image.repository .Values.image.digest }}
{{- else }}
{{- printf "%s:%s" .Values.image.repository $tag }}
{{- end }}
{{- end }}

{{/* Plain settings as name: value; empty and null values are left out so the server's defaults apply */}}
{{- define "tabby-web.plainEnv" -}}
{{- $c := .Values.config }}
{{- $g := .Values.gateway }}
{{- $a := .Values.auth }}
{{- $env := dict
  "PORT" $c.port
  "DEBUG" $c.debug
  "FRONTEND_URL" $c.frontendUrl
  "BACKEND_URL" $c.backendUrl
  "CORS_EXTRA_URL" $c.corsExtraUrl
  "SESSION_COOKIE_DOMAIN" $c.sessionCookieDomain
  "APP_ORIGIN" $c.appOrigin
  "SITE_ORIGIN" $c.siteOrigin
  "HTTP_HEADER_TIMEOUT" $c.httpHeaderTimeout
  "HTTP_BODY_TIMEOUT" $c.httpBodyTimeout
  "HSTS_MAX_AGE" $c.hstsMaxAge
  "HSTS_INCLUDE_SUBDOMAINS" $c.hstsIncludeSubdomains
  "CSP_GATEWAY_SOURCES" $c.cspGatewaySources
  "TRUSTED_PROXIES" $c.trustedProxies
  "FORWARD_AUTH_HEADER" $c.forwardAuthHeader
  "LOCAL_LOGIN" $c.localLogin
  "SMTP_FROM" $c.smtpFrom
  "GITHUB_ELIGIBLE_SPONSORSHIPS" $c.githubEligibleSponsorships
  "GITHUB_SPONSORS_MIN_PAYMENT" $c.githubSponsorsMinPayment
  "RUST_LOG" $c.rustLog
  "CONNECTION_GATEWAY_TLS_INSECURE" $g.tlsInsecure
  "CONNECTION_GATEWAY_REQUIRE_LOGIN" $g.requireLogin
  "SOCIAL_AUTH_GITHUB_KEY" $a.github.key
  "SOCIAL_AUTH_GITLAB_KEY" $a.gitlab.key
  "SOCIAL_AUTH_GITLAB_API_URL" $a.gitlab.apiUrl
  "SOCIAL_AUTH_GOOGLE_OAUTH2_KEY" $a.google.key
  "SOCIAL_AUTH_MICROSOFT_GRAPH_KEY" $a.microsoftGraph.key
  "SOCIAL_AUTH_AZUREAD_TENANT_OAUTH2_KEY" $a.azureadTenant.key
  "SOCIAL_AUTH_AZUREAD_TENANT_OAUTH2_TENANT_ID" $a.azureadTenant.tenantId
  "SOCIAL_AUTH_AUTH0_DOMAIN" $a.auth0.domain
  "SOCIAL_AUTH_AUTH0_KEY" $a.auth0.key
  "SOCIAL_AUTH_AUTH0_GROUPS_CLAIM" $a.auth0.groupsClaim
  "SOCIAL_AUTH_OIDC_OIDC_ENDPOINT" $a.oidc.endpoint
  "SOCIAL_AUTH_OIDC_KEY" $a.oidc.key
  "SOCIAL_AUTH_OIDC_NAME" $a.oidc.name
  "SOCIAL_AUTH_OIDC_GROUPS_CLAIM" $a.oidc.groupsClaim
}}
{{- if .Values.gateway.authSecret }}
{{- if $g.authCaKey }}{{ $_ := set $env "CONNECTION_GATEWAY_AUTH_CA" (printf "/certs/%s" $g.authCaKey) }}{{ end }}
{{- if $g.authCertificateKey }}{{ $_ := set $env "CONNECTION_GATEWAY_AUTH_CERTIFICATE" (printf "/certs/%s" $g.authCertificateKey) }}{{ end }}
{{- if $g.authKeyKey }}{{ $_ := set $env "CONNECTION_GATEWAY_AUTH_KEY" (printf "/certs/%s" $g.authKeyKey) }}{{ end }}
{{- end }}
{{- range $name := keys $env | sortAlpha }}
{{- $v := get $env $name }}
{{- if kindIs "float64" $v }}{{ $v = int64 $v }}{{ end }}{{/* or 31536000 renders as 3.1536e+07 */}}
{{- if and (not (kindIs "invalid" $v)) (ne (toString $v) "") }}
- name: {{ $name }}
  value: {{ toString $v | quote }}
{{- end }}
{{- end }}
{{- end }}

{{/* Secret settings for the chart's Secret, empty ones left out */}}
{{- define "tabby-web.secretEnv" -}}
{{- $a := .Values.auth }}
{{- $url := .Values.database.url }}
{{- if and (not $url) .Values.persistence.enabled }}{{ $url = "sqlite:////data/tabby.sqlite3" }}{{ end }}
{{- $env := dict
  "DATABASE_URL" $url
  "SMTP_URL" .Values.mail.smtpUrl
  "SOCIAL_AUTH_GITHUB_SECRET" $a.github.secret
  "SOCIAL_AUTH_GITLAB_SECRET" $a.gitlab.secret
  "SOCIAL_AUTH_GOOGLE_OAUTH2_SECRET" $a.google.secret
  "SOCIAL_AUTH_MICROSOFT_GRAPH_SECRET" $a.microsoftGraph.secret
  "SOCIAL_AUTH_AZUREAD_TENANT_OAUTH2_SECRET" $a.azureadTenant.secret
  "SOCIAL_AUTH_AUTH0_SECRET" $a.auth0.secret
  "SOCIAL_AUTH_OIDC_SECRET" $a.oidc.secret
}}
{{- range $name := keys $env | sortAlpha }}
{{- $v := get $env $name }}
{{- if $v }}
{{ $name }}: {{ $v | b64enc | quote }}
{{- end }}
{{- end }}
{{- end }}
