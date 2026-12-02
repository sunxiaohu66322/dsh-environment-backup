param(
    [string]$Type = "experience",
    [string]$Title = "",
    [string]$Content,
    [string]$Tags = "",
    [string]$Vault = "",
    [string]$ArchiveDir = ""
)

# Set defaults
if ([string]::IsNullOrEmpty($Title)) {
    $Title = "Archive-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
}
if ([string]::IsNullOrEmpty($ArchiveDir)) {
    $ArchiveDir = Join-Path $PSScriptRoot "archives"
}

# Create directories if not exist
if (-not (Test-Path $ArchiveDir)) {
    New-Item -ItemType Directory -Path $ArchiveDir | Out-Null
}

# Parse tags
$tagsArray = @()
if (-not [string]::IsNullOrEmpty($Tags)) {
    $tagsArray = $Tags -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ }
}

# Create YAML frontmatter
$frontmatter = @"
---
type: $Type
title: $Title
date: $(Get-Date -Format 'yyyy-MM-dd')
tags: $($tagsArray -join ', ')
author: dsh-agent
---
"@

# Write archive file
$filename = "$Title.md"
$filePath = Join-Path $ArchiveDir $filename
$yamlContent = $frontmatter -replace "^\r?\n", ""  # Remove leading newline
$output = "$yamlContent`n`n$Content"
$output | Out-File -FilePath $filePath -Encoding utf8

Write-Host "Archived to: $filePath"

# Sync to Obsidian if vault is specified
if (-not [string]::IsNullOrEmpty($Vault)) {
    # Create Obsidian Archives directory if not exist
    $obsidianPath = Join-Path $Vault "Archives"
    if (-not (Test-Path $obsidianPath)) {
        New-Item -ItemType Directory -Path $obsidianPath | Out-Null
    }
    
    # Copy to Obsidian
    $obsidianFile = Join-Path $obsidianPath $filename
    Copy-Item -Path $filePath -Destination $obsidianFile
    Write-Host "Synced to Obsidian: $obsidianFile"
}

# Return the file path for verification
Write-Host "Done! Archive saved at: $filePath"
return $filePath
