---
name: archive-experience
description: "Archive experience, lessons learned, and system modifications to memory and Obsidian knowledge base. Use this skill when you want to save important information for future reference, document System architecture, or preserve knowledge from agent sessions."
compatibility: Requires access to system files and Obsidian vault path configuration.
allowed-tools: File system operations (read/write), Bash commands for Obsidian sync.
---

# Experience Archive Skill for DSH

Use this skill to archive important information such as:
- Agent experience and lessons learned
- System architecture and modifications
- Troubleshooting notes and fixes
- Configuration changes
- Key insights from agent sessions

## Configuration

Before using this skill, ensure your system has the following configured:

| You need | How to configure |
| :-- | :-- |
| Memory path | Set in skill arguments or use default `~/.dsh/memory/` |
| Obsidian vault path | Set in skill arguments or use default `~/.obsidian/` |
| Archive format | Markdown with YAML frontmatter |

## Usage

When you want to archive information, call this skill with:

```powershell
# Archive experience to memory (Windows)
powershell -ExecutionPolicy Bypass -File <skill-dir>/archive.ps1 -Type experience -Title "Title" -Content "Content" -Tags "tag1,tag2"

# Archive to Obsidian
powershell -ExecutionPolicy Bypass -File <skill-dir>/archive.ps1 -Type experience -Title "Title" -Content "Content" -Tags "tag1,tag2" -Vault "C:\path\to\obsidian\vault"
```

## Archive Format

All archives use Markdown with YAML frontmatter:

```yaml
---
type: experience | system | fix | config
title: "Archive Title"
date: "2026-09-05"
tags: [tag1, tag2]
author: dsh-agent
---
Content goes here...
```

## Integration with DSH

This skill automatically integrates with DSH's session system:
- Archives are stored in `F:\Users\Administrator\.agents\skills\archive-experience\archives\`
- Session notes are synced to memory
- Important configurations are backed up

## Best Practices

1. **Archive early** - Don't wait until information is forgotten
2. **Be specific** - Include concrete examples and solutions
3. **Use tags** - Tag archives for easy retrieval
4. **Sync regularly** - Keep Obsidian vault synchronized

## Troubleshooting

| Issue | Solution |
| :-- | :-- |
| Permission denied | Check file system permissions |
| Obsidian sync failed | Verify Obsidian vault path |
| Archive not found | Check archive directory structure |

## Related Skills

- `skill-filesystem` - File system operations
- `tool-fs` - File system tools for DSH
- `dsh-plugin-register` - DSH plugin registration standard process

## Notes

- Archives are stored locally in `F:\Users\Administrator\.agents\skills\archive-experience\archives\`
- Obsidian sync requires Obsidian to be installed
- Session archives are automatically created for each agent session

## Implementation

This skill uses a PowerShell script (`archive.ps1`) to archive information to the local file system and sync to Obsidian.

**Features:**
- Create archive with YAML frontmatter
- Sync to Obsidian vault
- Support for multiple archive types (experience, system, fix, config)
- Tag support for easy retrieval
