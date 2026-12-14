import site from '../messages/de.json';
import auth from '../../modules/auth/messages/de.json';
import catalog from '../../modules/models/catalog/messages/de.json';
import demo from '../../modules/demo/messages/de.json';
import docs from '../../modules/docs/messages/de.json';
import home from '../../modules/home/messages/de.json';
import console from '../../modules/console/messages/de.json';
import analytics from '../../modules/console/analytics/messages/de.json';
import billing from '../../modules/console/billing/messages/de.json';
import modelCommon from '../../modules/models/detail/messages/de.json';
import overview from '../../modules/models/detail/messages/overview/de.json';
import integration from '../../modules/models/detail/messages/integration/de.json';
import playground from '../../modules/models/detail/messages/playground/de.json';

import cmsModel from '../../modules/cms-model-page/messages/de.json';

export default {
  site,
  cmsModel,
  auth,
  catalog,
  demo,
  docs,
  home,
  console,
  analytics,
  billing,
  modelDetail: { ...modelCommon, overview, integration, playground },
};
