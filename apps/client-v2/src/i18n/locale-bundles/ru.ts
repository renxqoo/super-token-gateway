import site from '../messages/ru.json';
import auth from '../../modules/auth/messages/ru.json';
import catalog from '../../modules/models/catalog/messages/ru.json';
import demo from '../../modules/demo/messages/ru.json';
import docs from '../../modules/docs/messages/ru.json';
import home from '../../modules/home/messages/ru.json';
import console from '../../modules/console/messages/ru.json';
import analytics from '../../modules/console/analytics/messages/ru.json';
import billing from '../../modules/console/billing/messages/ru.json';
import modelCommon from '../../modules/models/detail/messages/ru.json';
import overview from '../../modules/models/detail/messages/overview/ru.json';
import integration from '../../modules/models/detail/messages/integration/ru.json';
import playground from '../../modules/models/detail/messages/playground/ru.json';

import cmsModel from '../../modules/cms-model-page/messages/ru.json';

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
