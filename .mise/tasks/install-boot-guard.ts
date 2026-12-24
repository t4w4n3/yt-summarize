#!/usr/bin/env node
//MISE description="Install the boot-time host-network guard for podman-restart (pasta race at reboot)"
import { join } from 'node:path';
import { createDefaultDeps, runInstallBootGuard } from '../../scripts/boot-guard.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

process.exit(runInstallBootGuard(createDefaultDeps(), ROOT));
