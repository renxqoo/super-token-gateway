import { randomUUID } from 'node:crypto';
import { documentPath, documentRevision, nativeModel, type RealCmsAdmin } from './cms-admin';
import { realEnvelope, realRecord, realRequest } from './content-http';

export async function copyHaModel(admin: RealCmsAdmin, sourceId: string, locale: string) {
  const source = await admin.json('GET', `${documentPath(sourceId)}?locale=${locale}`);
  const suffix = randomUUID();
  const slug = `cms-ha-${suffix}`;
  const title = `HA baseline ${suffix}`;
  const modelId = `oneaster-ha/${suffix}`;
  const value = await admin.json('POST', `${documentPath(sourceId)}/copies`, {
    revision: documentRevision(source),
    locale,
    data: {
      slug,
      title,
      modelId,
      contentLocales: [locale],
      seo: { title, description: 'Isolated shared CMS delivery acceptance', allowIndex: false },
    },
  });
  const created = nativeModel(value);
  if (created.id === sourceId || created.data.slug !== slug || created.data.modelId !== modelId)
    throw new Error('CMS copy did not create an independent native test model');
  return { id: created.id, slug, title, modelId, locale };
}
export type HaSubject = Awaited<ReturnType<typeof copyHaModel>>;
export async function publishHaModel(admin: RealCmsAdmin, subject: HaSubject) {
  const current = await admin.json('GET', `${documentPath(subject.id)}?locale=${subject.locale}`);
  return admin.json('POST', `${documentPath(subject.id)}/publications`, {
    revision: documentRevision(current),
    locale: subject.locale,
  });
}
export async function editHaDraft(admin: RealCmsAdmin, subject: HaSubject, title: string) {
  const current = await admin.json('GET', `${documentPath(subject.id)}?locale=${subject.locale}`);
  return admin.json('PATCH', documentPath(subject.id), {
    revision: documentRevision(current),
    locale: subject.locale,
    data: {
      title,
      seo: { title, description: 'Isolated shared CMS delivery acceptance', allowIndex: false },
    },
  });
}
export async function archiveHaModel(admin: RealCmsAdmin, subject: HaSubject) {
  const current = await admin.json('GET', `${documentPath(subject.id)}?locale=${subject.locale}`);
  await admin.json('DELETE', `${documentPath(subject.id)}?revision=${documentRevision(current)}`);
}
export async function haModel(origin: string, subject: HaSubject) {
  const envelope = await realEnvelope(origin, `/v1/public/models/${subject.slug}`, {
    locale: subject.locale,
  });
  const model = realRecord(envelope.data.model);
  if (model.id !== subject.id || model.modelId !== subject.modelId)
    throw new Error('HA model delivery lost its stable identity');
  return { ...envelope, model };
}
export async function haStatus(origin: string, subject: HaSubject) {
  const response = await realRequest(origin, `/v1/public/models/${subject.slug}`, {
    query: { locale: subject.locale },
  });
  await response.body?.cancel();
  return response.status;
}
