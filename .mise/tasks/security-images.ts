#!/usr/bin/env node
//MISE description="Build app/worker/vpn images and scan them with Trivy (HIGH,CRITICAL fixed vulns)"
//MISE sources=["image/**", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "src/**", "scripts/security-images.ts", "scripts/up.ts", ".mise/tasks/security-images.ts"]
import { join } from 'node:path';
import { createDefaultDeps, runSecurityImages } from '../../scripts/security-images.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const exitCode = runSecurityImages(createDefaultDeps(ROOT));
process.exit(exitCode);
