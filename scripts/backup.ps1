param(
  [string]$OutputDirectory = "backups/latest",
  [string]$PostgresContainer = "",
  [string]$PostgresDatabase = "akp",
  [string]$MinioContainer = "",
  [string]$ManagedRepository = "",
  [int]$PublicationLockMinutes = 10
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

function Resolve-InputPath {
  param([Parameter(Mandatory = $true)][string]$Value)
  if ([IO.Path]::IsPathRooted($Value)) {
    return [IO.Path]::GetFullPath($Value)
  }
  return [IO.Path]::GetFullPath((Join-Path (Get-Location) $Value))
}

function Invoke-ExternalChecked {
  param(
    [Parameter(Mandatory = $true)][string]$Operation,
    [Parameter(Mandatory = $true)][scriptblock]$Command
  )
  $output = @(& $Command 2>&1)
  $exitCode = $LASTEXITCODE
  if ($exitCode -ne 0) {
    $detail = ($output | Out-String).Trim()
    throw "$Operation failed with exit code $exitCode.$(if ($detail) { " Detail: $detail" })"
  }
  return $output
}

function Resolve-ComposeContainer {
  param([Parameter(Mandatory = $true)][string]$Service)
  $id = ((Invoke-ExternalChecked "resolve Compose service '$Service'" {
    docker compose ps -q $Service
  }) | Out-String).Trim()
  if ([string]::IsNullOrWhiteSpace($id)) {
    throw "Compose service '$Service' is not running. Start the disposable recovery services first."
  }
  return $id
}

$PostgresContainer = if ($PostgresContainer) { $PostgresContainer } else { Resolve-ComposeContainer "postgres" }
$MinioContainer = if ($MinioContainer) { $MinioContainer } else { Resolve-ComposeContainer "minio" }
if (-not $PostgresContainer -or -not $MinioContainer) {
  throw "PostgreSQL and MinIO Compose services must be running"
}
if ($PostgresDatabase -notmatch '^[A-Za-z_][A-Za-z0-9_]{0,62}$') {
  throw "PostgreSQL database name must be a simple identifier."
}
if ($PublicationLockMinutes -lt 1 -or $PublicationLockMinutes -gt 1440) {
  throw "PublicationLockMinutes must be between 1 and 1440."
}
$target = Resolve-InputPath $OutputDirectory
if (Test-Path -LiteralPath $target) {
  $existing = Get-ChildItem -LiteralPath $target -Force | Select-Object -First 1
  if ($null -ne $existing) {
    throw "Backup output directory must be new or empty: $target"
  }
} else {
  New-Item -ItemType Directory -Path $target | Out-Null
}
$configuredManagedRepository = if (-not [string]::IsNullOrWhiteSpace($ManagedRepository)) {
  $ManagedRepository
} elseif (-not [string]::IsNullOrWhiteSpace($env:AKP_MANAGED_REPO)) {
  $env:AKP_MANAGED_REPO
} else {
  # The one this installation uses. A backup must never leave it out in silence.
  $installed = (Invoke-ExternalChecked "find the managed repository" {
    node (Join-Path $PSScriptRoot "managed-repository.mjs")
  } | Out-String).Trim()
  if (Test-Path -LiteralPath $installed -PathType Container) {
    $installed
  } else {
    Write-Warning "There is no approved knowledge in $installed yet: the backup has none."
    $null
  }
}
$managedRepositoryPresent = $false
$managedRepositoryHeadRevision = $null
$managedPath = $null
if ($configuredManagedRepository) {
  $managedPath = Resolve-InputPath $configuredManagedRepository
  if (-not (Test-Path -LiteralPath $managedPath -PathType Container)) {
    throw "AKP_MANAGED_REPO was configured but does not exist: $managedPath"
  }
  $isGit = ((Invoke-ExternalChecked "verify managed repository" {
    git -C $managedPath rev-parse --is-inside-work-tree
  }) | Out-String).Trim()
  if ($isGit -ne "true") {
    throw "AKP_MANAGED_REPO must be a Git work tree: $managedPath"
  }
  $managedRepositoryPresent = $true
}

$publicationLockOwner = $null
$publicationLockKey = $null
$publicationSerializationVerified = $false

try {
  if ($managedRepositoryPresent) {
    $publicationLockOwner = "backup:$([guid]::NewGuid().ToString('N'))"
    $publicationLockKey = ((Invoke-ExternalChecked "derive managed repository publication key" {
      node -e "const {createHash}=require('node:crypto'); const {realpathSync}=require('node:fs'); const path=require('node:path'); let resolved; try { resolved=realpathSync.native(process.argv[1]); } catch { resolved=path.resolve(process.argv[1]); } if (process.platform==='win32') resolved=resolved.toLowerCase(); process.stdout.write(createHash('sha256').update(resolved).digest('hex'));" $managedPath
    }) | Out-String).Trim().ToLowerInvariant()
    if ($publicationLockKey -notmatch '^[a-f0-9]{64}$') {
      throw "Could not derive the managed repository publication lock key."
    }

    $lockOwner = ((Invoke-ExternalChecked "acquire managed repository publication lock" {
      docker exec $PostgresContainer psql -U akp -d $PostgresDatabase -Atq -v ON_ERROR_STOP=1 -c "insert into repository_publication_locks(repository_key,owner,expires_at) values('$publicationLockKey','$publicationLockOwner',now()+make_interval(mins => $PublicationLockMinutes)) on conflict(repository_key) do update set owner=excluded.owner,expires_at=excluded.expires_at,updated_at=now() where repository_publication_locks.expires_at < now() returning owner;"
    }) | Out-String).Trim()
    if ($lockOwner -ne $publicationLockOwner) {
      throw "Managed repository publication is active; refusing a cross-revision backup."
    }

    $ambiguousReviewCount = [int](((Invoke-ExternalChecked "check publication recovery state" {
      docker exec $PostgresContainer psql -U akp -d $PostgresDatabase -At -v ON_ERROR_STOP=1 -c "select count(*) from reviews where status in ('PUBLISHING','ROLLING_BACK','PUBLICATION_RECOVERY_REQUIRED','ROLLBACK_RECOVERY_REQUIRED');"
    }) | Out-String).Trim())
    if ($ambiguousReviewCount -ne 0) {
      throw "Managed repository has $ambiguousReviewCount ambiguous publication/recovery review state(s); reconcile them before backup."
    }

    $managedRepositoryHeadRevision = ((Invoke-ExternalChecked "read locked managed repository HEAD" {
      git -C $managedPath rev-parse HEAD
    }) | Out-String).Trim().ToLowerInvariant()
    if ($managedRepositoryHeadRevision -notmatch '^[a-f0-9]{40}$') {
      throw "AKP_MANAGED_REPO HEAD is not a canonical 40-character Git revision."
    }
  }

$migrationRows = @(Invoke-ExternalChecked "read applied migration inventory" {
  docker exec $PostgresContainer psql -U akp -d $PostgresDatabase -At -F '|' -v ON_ERROR_STOP=1 -c "select name || '|' || coalesce(checksum,'') from schema_migrations order by name;"
})
$migrations = @(
  $migrationRows |
    ForEach-Object { $_.ToString().Trim() } |
    Where-Object { $_ } |
    ForEach-Object {
      $parts = $_ -split '\|', 2
      if ($parts.Count -ne 2 -or [string]::IsNullOrWhiteSpace($parts[0])) {
        throw "Applied migration inventory has an invalid row."
      }
      [ordered]@{ name = $parts[0]; checksum = $parts[1] }
    }
)
if ($migrations.Count -lt 1) {
  throw "The platform database contains no applied migrations; refusing to create a recovery artifact."
}
$artifactNames = @("postgres.dump", "minio-data.tar", "configuration-metadata.json")

$durableStateTables = @(
  "knowledge_profile_revisions",
  "vaults",
  "agent_sessions",
  "workspace_session_participants",
  "workspace_context_revision_sets",
  "workspace_claims",
  "workspace_events",
  "workspace_offline_drafts",
  "workspace_decision_candidates",
  "reviews",
  "truth_revision_heads",
  "truth_revisions",
  "truth_support_sets",
  "temporal_facts",
  "federated_graph_projection_revisions",
  "assurance_runs",
  "assurance_findings",
  "assurance_finding_events",
  "source_connector_registrations",
  "source_connector_checkpoints",
  "source_connector_events",
  "context_fabric_peers"
)
$rebuildableProjectionTables = @(
  "embedding_generations",
  "unit_embeddings",
  "federated_graph_nodes",
  "federated_graph_edges",
  "knowledge_entities",
  "knowledge_entity_facts",
  "knowledge_entity_mentions",
  "knowledge_entity_graph_builds",
  "knowledge_entity_themes",
  "knowledge_theme_builds",
  "context_packets"
)
docker exec $PostgresContainer pg_dump -U akp -d $PostgresDatabase -Fc --exclude-table-data=repository_publication_locks -f /tmp/akp-backup.dump
if ($LASTEXITCODE -ne 0) { throw "pg_dump failed" }
docker cp "${PostgresContainer}:/tmp/akp-backup.dump" (Join-Path $target "postgres.dump")
if ($LASTEXITCODE -ne 0) { throw "docker cp for PostgreSQL backup failed" }
docker exec $PostgresContainer rm -f /tmp/akp-backup.dump

$minioData = Join-Path $target "minio-data.tar"
$inspectJson = @(docker inspect $MinioContainer 2>&1)
if ($LASTEXITCODE -ne 0) {
  $detail = ($inspectJson | Out-String).Trim()
  throw "Could not inspect MinIO container.$(if ($detail) { " Detail: $detail" })"
}
try {
  $inspect = $inspectJson | ConvertFrom-Json
  $minioVolume = @(
    $inspect[0].Mounts |
      Where-Object { $_.Destination -eq "/data" -and $_.Type -eq "volume" } |
      Select-Object -ExpandProperty Name
  ) | Select-Object -First 1
} catch {
  throw "Could not parse MinIO container mounts: $($_.Exception.Message)"
}
if ([string]::IsNullOrWhiteSpace($minioVolume)) {
  throw "Could not resolve MinIO data volume"
}
$helper = "akp-backup-$([guid]::NewGuid().ToString('N'))"
try {
  docker create --name $helper -v "${minioVolume}:/data:ro" busybox:1.37 sh -c "sleep 300" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Backup helper creation failed" }
  docker start $helper | Out-Null
  docker exec $helper tar -cf /tmp/akp-minio.tar -C /data .
  if ($LASTEXITCODE -ne 0) { throw "MinIO archive failed" }
  docker cp "${helper}:/tmp/akp-minio.tar" $minioData
  if ($LASTEXITCODE -ne 0) { throw "docker cp for MinIO backup failed" }
} finally {
  docker rm -f $helper 2>$null | Out-Null
}

if ($managedRepositoryPresent) {
  $renewedOwner = ((Invoke-ExternalChecked "renew managed repository publication lock" {
    docker exec $PostgresContainer psql -U akp -d $PostgresDatabase -Atq -v ON_ERROR_STOP=1 -c "update repository_publication_locks set expires_at=now()+make_interval(mins => $PublicationLockMinutes),updated_at=now() where repository_key='$publicationLockKey' and owner='$publicationLockOwner' returning owner;"
  }) | Out-String).Trim()
  if ($renewedOwner -ne $publicationLockOwner) {
    throw "Managed repository publication lock was lost during backup; refusing a cross-revision artifact."
  }

  $bundlePath = Join-Path $target "managed-knowledge.bundle"
  Invoke-ExternalChecked "create managed knowledge Git bundle" {
    git -C $managedPath bundle create $bundlePath --all
  } | Out-Null
  Invoke-ExternalChecked "verify managed knowledge Git bundle" {
    git -C $managedPath bundle verify $bundlePath
  } | Out-Null

  $finalHeadRevision = ((Invoke-ExternalChecked "verify managed repository HEAD remained stable" {
    git -C $managedPath rev-parse HEAD
  }) | Out-String).Trim().ToLowerInvariant()
  $finalLockOwner = ((Invoke-ExternalChecked "verify managed repository publication lock ownership" {
    docker exec $PostgresContainer psql -U akp -d $PostgresDatabase -At -v ON_ERROR_STOP=1 -c "select owner from repository_publication_locks where repository_key='$publicationLockKey';"
  }) | Out-String).Trim()
  if (
    $finalHeadRevision -ne $managedRepositoryHeadRevision -or
    $finalLockOwner -ne $publicationLockOwner
  ) {
    throw "Managed repository changed or publication serialization was lost during backup; refusing a cross-revision artifact."
  }
  $publicationSerializationVerified = $true
  $artifactNames += "managed-knowledge.bundle"
}

$configuration = [ordered]@{
  format = "akp-configuration-metadata-v3"
  managedRepositoryPresent = [bool]$managedRepositoryPresent
  vectorEnabled = ($env:AKP_VECTOR_ENABLED -eq "true")
  ingestRootsConfigured = -not [string]::IsNullOrWhiteSpace($env:AKP_INGEST_ROOTS)
  secretsIncluded = $false
  federationCredentialMaterialIncluded = $false
  modelProviderSecretsIncluded = $false
}
$configuration | ConvertTo-Json -Depth 5 |
  Set-Content -LiteralPath (Join-Path $target "configuration-metadata.json") -Encoding utf8

$files = @(
  foreach ($name in $artifactNames) {
    $artifact = Join-Path $target $name
    if (-not (Test-Path -LiteralPath $artifact -PathType Leaf)) {
      throw "Expected backup artifact was not created: $name"
    }
    $item = Get-Item -LiteralPath $artifact
    [ordered]@{
      name = $name
      bytes = $item.Length
      sha256 = (Get-FileHash -LiteralPath $artifact -Algorithm SHA256).Hash.ToLowerInvariant()
    }
  }
)
$manifest = [ordered]@{
  format = "akp-backup-v4"
  createdAt = (Get-Date).ToUniversalTime().ToString("o")
  database = [ordered]@{
    migrationCount = $migrations.Count
    migrations = @($migrations)
  }
  durableState = [ordered]@{
    includedViaPostgresDump = @($durableStateTables)
    excludedEphemeralTables = @("repository_publication_locks")
    federationConfiguration = [ordered]@{
      credentialReferencesOnly = $true
      secretsIncluded = $false
    }
  }
  derivedState = [ordered]@{
    rebuildableTables = @($rebuildableProjectionTables)
    reconciliationAction = "REBUILD_DERIVED_PROJECTIONS"
    canonicalAuthority = "MANAGED_GIT_AND_DURABLE_SOURCE_STATE"
  }
  managedRepository = [ordered]@{
    configured = [bool]$managedRepositoryPresent
    bundleIncluded = [bool]$managedRepositoryPresent
    headRevision = $managedRepositoryHeadRevision
    publicationSerializationVerified = [bool]$publicationSerializationVerified
    publicationLockKey = $publicationLockKey
  }
  files = $files
}
$manifest | ConvertTo-Json -Depth 8 |
  Set-Content -LiteralPath (Join-Path $target "manifest.json") -Encoding utf8
Write-Output ($manifest | ConvertTo-Json -Depth 8)
} finally {
  if ($publicationLockOwner -and $publicationLockKey) {
    try {
      docker exec $PostgresContainer psql -U akp -d $PostgresDatabase -v ON_ERROR_STOP=1 -c "delete from repository_publication_locks where repository_key='$publicationLockKey' and owner='$publicationLockOwner';" *> $null
    } catch {
      Write-Warning "Could not release managed repository publication lock; it remains lease-bounded."
    }
  }
}
