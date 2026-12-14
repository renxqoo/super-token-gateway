import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type {
  FullResult,
  FullConfig,
  Reporter,
  TestCase,
  TestError,
  TestResult,
  TestStep,
  Suite,
} from '@playwright/test/reporter';
import { redactRealServiceText } from './config';

interface RunRecord {
  area: 'published-journey' | 'published-documentation' | 'draft-preview' | 'CMS-HA-publication';
  project: string;
  previewSubject?: string;
  previewRevision?: string;
  title: string;
  status: string;
  durationMilliseconds: number;
  errors: string[];
  evidence: unknown;
}

function testArea(file: string): RunRecord['area'] {
  if (file.endsWith('/cms-ha.real.ts')) return 'CMS-HA-publication';
  if (file.endsWith('/preview.real.ts')) return 'draft-preview';
  if (file.endsWith('/documentation.real.ts')) return 'published-documentation';
  return 'published-journey';
}

export default class RealServiceReporter implements Reporter {
  private readonly output: string;
  private readonly startedAt = new Date().toISOString();
  private readonly tests: RunRecord[] = [];
  private readonly errors: string[] = [];
  private plannedTests = 0;
  private readonly listing = process.argv.includes('--list');

  constructor({ output }: { output: string }) {
    this.output = output;
  }

  onBegin(_config: FullConfig, suite: Suite) {
    this.plannedTests = suite.allTests().length;
    mkdirSync(this.output, { recursive: true });
    this.save('running');
    process.stdout.write(`Collected ${this.plannedTests} real service tests\n`);
    if (this.listing)
      for (const test of suite.allTests())
        process.stdout.write(`${test.parent.project()?.name}: ${test.title}\n`);
  }

  onTestEnd(test: TestCase, result: TestResult) {
    const attachment = result.attachments.find((entry) => entry.name === 'real-service-evidence');
    let evidence: unknown = null;
    if (attachment?.path) {
      try {
        evidence = JSON.parse(readFileSync(attachment.path, 'utf8')) as unknown;
      } catch {
        evidence = { error: 'Evidence attachment is unreadable' };
      }
    }
    this.tests.push({
      area: testArea(test.location.file),
      project: test.parent.project()?.name ?? '',
      previewSubject: test.annotations.find((entry) => entry.type === 'preview-subject')
        ?.description,
      previewRevision: test.annotations.find((entry) => entry.type === 'preview-revision')
        ?.description,
      title: test.title,
      status: result.status,
      durationMilliseconds: result.duration,
      errors: result.errors.map((error) => redactRealServiceText(error.message ?? 'Test failed')),
      evidence,
    });
    this.save('running');
    process.stdout.write(`${result.status}: ${test.parent.project()?.name} / ${test.title}\n`);
  }

  onError(error: TestError) {
    this.errors.push(redactRealServiceText(error.message ?? 'Runner infrastructure failure'));
    this.save('infrastructure-error');
    process.stderr.write(
      'Real service runner infrastructure failed; inspect configured origins.\n',
    );
  }

  onStepEnd(_test: TestCase, _result: TestResult, step: TestStep) {
    if (step.category === 'test.step' && step.title.startsWith('Published model '))
      process.stdout.write(`Checked ${step.title}\n`);
  }

  onEnd(result: FullResult) {
    this.save(result.status);
    process.stdout.write(`Real service evidence: ${resolve(this.output, 'summary.json')}\n`);
  }

  private save(status: string) {
    const summary = {
      startedAt: this.startedAt,
      updatedAt: new Date().toISOString(),
      status: this.listing ? 'collected' : status,
      plannedTests: this.plannedTests,
      errors: this.errors,
      tests: this.tests,
      excluded: ['paid inference', 'payments', 'key creation/revocation', 'account changes'],
    };
    writeFileSync(resolve(this.output, 'summary.json'), JSON.stringify(summary, null, 2));
  }
}
