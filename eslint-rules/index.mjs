import fetchChecksOk from './fetch-checks-ok.mjs';
import noDayTimestampString from './no-day-timestamp-string.mjs';
import noDirectStorage from './no-direct-storage.mjs';
import noJobHardDelete from './no-job-hard-delete.mjs';
import noRawErrorToClient from './no-raw-error-to-client.mjs';
import noSwallowedRejection from './no-swallowed-rejection.mjs';

/** Jobfill's own lint rules, registered as `jobfill/<name>`. Each has RuleTester fixtures in tests/lint/. */
export default {
  rules: {
    'fetch-checks-ok': fetchChecksOk,
    'no-day-timestamp-string': noDayTimestampString,
    'no-direct-storage': noDirectStorage,
    'no-job-hard-delete': noJobHardDelete,
    'no-raw-error-to-client': noRawErrorToClient,
    'no-swallowed-rejection': noSwallowedRejection,
  },
};
