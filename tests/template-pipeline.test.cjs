'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const read=p=>fs.readFileSync('.github/workflows/'+p,'utf8');
test('shared deployment caches dependencies only and still builds and deploys',()=>{
 const s=read('reusable-deploy.yml');
 assert.equal((s.match(/uses: actions\/cache@v4/g)||[]).length,2);
 assert.match(s,/path: ~\/\.npm\n/);
 assert.match(s,/path: ~\/\.nuget\/packages\n/);
 const cacheSteps=s.split(/\n      - name: /).filter(step=>step.includes('uses: actions/cache@v4'));
 assert.equal(cacheSteps.length,2);
 for(const step of cacheSteps) assert.doesNotMatch(step,/path: .*node_modules|path: .*\.deploy/);
 assert.match(s,/hashFiles\(format\('\{0\}\/package-lock\.json', inputs\.frontend_path\)/);
 assert.match(s,/hashFiles\('\*\*\/\*\.csproj'/);
 assert.match(s,/npm ci --prefer-offline\n\s*npm run build/);
 assert.match(s,/dotnet publish/);
 assert.match(s,/cancel-in-progress: false/);
 assert.match(s,/uses: azure\/login@v2/);
 assert.match(s,/Smoke test deployed catalog API/);
 assert.ok(s.indexOf('Cache npm package downloads')<s.indexOf('name: Prepare frontend'));
 assert.ok(s.indexOf('Cache NuGet package downloads')<s.indexOf('run: dotnet publish'));
});
test('template wrapper skips documentation-only pushes but retains manual deployment',()=>{
 const s=read('deploy.yml');
 assert.match(s,/paths-ignore:\s*\n\s*- 'README\.md'\s*\n\s*- 'docs\/\*\*'/);
 assert.match(s,/workflow_dispatch:/);
 assert.match(s,/reusable-deploy\.yml@main/);
});
test('infrastructure CI cancels obsolete PR checks only and retains all validation',()=>{
 const s=read('validate-infra.yml');
 assert.match(s,/cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
 assert.match(s,/az bicep build --file infra\/main\.bicep/);
 assert.match(s,/az bicep build-params/);
 assert.match(s,/bootstrap\/shared-cosmos\.bicep/);
 assert.match(s,/rhysd\/actionlint:1\.7\.12/);
 assert.match(s,/node --test tests\/template-pipeline\.test\.cjs/);
});

test('static deployments optionally reuse only the same-run tested frontend',()=>{
 const s=read('reusable-deploy.yml');
 assert.match(s,/frontend_artifact_name:/);
 assert.match(s,/Prebuilt frontend artifacts are supported only for static deployments/);
 assert.match(s,/uses: actions\/download-artifact@v4/);
 assert.doesNotMatch(s,/run-id:|github-token:/);
 assert.match(s,/test -f \.deploy\/prebuilt-frontend\/index\.html/);
 assert.ok(s.indexOf('name: Verify prebuilt static entrypoint')<s.indexOf('name: Azure login with GitHub OIDC'));
 assert.match(s,/inputs\.frontend_artifact_name == '' && hashFiles/);
 assert.match(s,/if \[\[ -n "\$FRONTEND_ARTIFACT_NAME" \]\]; then\n\s*deploy_path="\.deploy\/prebuilt-frontend"\n\s*elif/);
 assert.match(s,/skip_app_build: true/);
 assert.match(s,/timeout-minutes: 8/);
 assert.match(s,/curl --connect-timeout 5 --max-time 10/);
});
