import site from '../messages/ko.json';
import auth from '../../modules/auth/messages/ko.json';
import catalog from '../../modules/models/catalog/messages/ko.json';
import demo from '../../modules/demo/messages/ko.json';
import docs from '../../modules/docs/messages/ko.json';
import home from '../../modules/home/messages/ko.json';
import console from '../../modules/console/messages/ko.json';
import analytics from '../../modules/console/analytics/messages/ko.json';
import billing from '../../modules/console/billing/messages/ko.json';
import modelCommon from '../../modules/models/detail/messages/ko.json';
import overview from '../../modules/models/detail/messages/overview/ko.json';
import integration from '../../modules/models/detail/messages/integration/ko.json';
import playground from '../../modules/models/detail/messages/playground/ko.json';

import cmsModel from '../../modules/cms-model-page/messages/ko.json';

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
