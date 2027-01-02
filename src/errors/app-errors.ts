import { HttpException, HttpStatus } from '@nestjs/common';

export type AppErrorDef = {
  code: string;
  status: number;
  message: string;
};

export const APP_ERRORS = {
  AUTH_PASSWORD_DISABLED: {
    code: 'ERR-ARC-AUTH-01',
    status: HttpStatus.FORBIDDEN,
    message:
      'Password sign-in is turned off. Use Google, or ask an administrator for a service token.',
  },
  AUTH_INVALID_CREDENTIALS: {
    code: 'ERR-ARC-AUTH-02',
    status: HttpStatus.UNAUTHORIZED,
    message:
      'That username or password is incorrect. Try again, or sign in with Google.',
  },
  AUTH_SSO_NOT_CONFIGURED: {
    code: 'ERR-ARC-AUTH-03',
    status: HttpStatus.UNAUTHORIZED,
    message:
      'Google sign-in is not set up on the server. Ask an administrator to configure it.',
  },
  AUTH_SSO_MISSING_EMAIL: {
    code: 'ERR-ARC-AUTH-04',
    status: HttpStatus.UNAUTHORIZED,
    message:
      'Google did not share an email for this account. Try another Google account.',
  },
  AUTH_SSO_UNVERIFIED_EMAIL: {
    code: 'ERR-ARC-AUTH-05',
    status: HttpStatus.UNAUTHORIZED,
    message:
      'That Google email is not verified. Verify it with Google, then try again.',
  },
  AUTH_SSO_INVALID_TOKEN: {
    code: 'ERR-ARC-AUTH-06',
    status: HttpStatus.UNAUTHORIZED,
    message: 'Google sign-in did not complete. Close the prompt and try again.',
  },
  AUTH_SSO_UNASSIGNED: {
    code: 'ERR-ARC-AUTH-07',
    status: HttpStatus.UNAUTHORIZED,
    message:
      'No Arc Todo user is assigned to this Google account. Ask an administrator to add your email, then try again.',
  },
  AUTH_SESSION_USER_MISSING: {
    code: 'ERR-ARC-AUTH-08',
    status: HttpStatus.UNAUTHORIZED,
    message: 'Your session is no longer valid. Sign in again to continue.',
  },
  AUTH_JWT_USER_MISSING: {
    code: 'ERR-ARC-AUTH-09',
    status: HttpStatus.UNAUTHORIZED,
    message: 'Your session is no longer valid. Sign in again to continue.',
  },
  AUTH_MOBILE_UPLOAD_TOKEN: {
    code: 'ERR-ARC-AUTH-21',
    status: HttpStatus.UNAUTHORIZED,
    message:
      'This phone upload link expired or is not valid. Generate a new QR code in Arc Extension.',
  },
  AUTH_MOBILE_TOKEN_SCOPE: {
    code: 'ERR-ARC-AUTH-22',
    status: HttpStatus.UNAUTHORIZED,
    message: 'This link only uploads evidence and cannot be used to sign in.',
  },
  AUTH_SESSION_EXPIRED: {
    code: 'ERR-ARC-AUTH-10',
    status: HttpStatus.UNAUTHORIZED,
    message: 'Your session ended. Sign in again to continue.',
  },
  AUTH_SERVICE_ADMIN_MISSING: {
    code: 'ERR-ARC-AUTH-12',
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message:
      'Service sign-in is not ready. Ask an administrator to check ADMIN_USERNAME.',
  },
  AUTH_DESKTOP_CODE_INVALID: {
    code: 'ERR-ARC-AUTH-13',
    status: HttpStatus.UNAUTHORIZED,
    message: 'That Arc IDE sign-in code is not valid. Start the connection again.',
  },
  AUTH_DESKTOP_CODE_EXPIRED: {
    code: 'ERR-ARC-AUTH-14',
    status: HttpStatus.UNAUTHORIZED,
    message: 'That Arc IDE sign-in code expired. Start the connection again.',
  },
  AUTH_DESKTOP_CODE_REUSED: {
    code: 'ERR-ARC-AUTH-15',
    status: HttpStatus.UNAUTHORIZED,
    message: 'That Arc IDE sign-in code was already used. Start the connection again.',
  },
  AUTH_DESKTOP_VERIFIER: {
    code: 'ERR-ARC-AUTH-16',
    status: HttpStatus.UNAUTHORIZED,
    message: 'Arc IDE could not confirm this sign-in. Start the connection again.',
  },
  AUTH_DESKTOP_REFRESH_INVALID: {
    code: 'ERR-ARC-AUTH-17',
    status: HttpStatus.UNAUTHORIZED,
    message: 'Arc IDE needs you to sign in again.',
  },
  AUTH_DESKTOP_REFRESH_EXPIRED: {
    code: 'ERR-ARC-AUTH-18',
    status: HttpStatus.UNAUTHORIZED,
    message: 'Arc IDE sign-in expired. Sign in again to continue.',
  },
  AUTH_DESKTOP_REFRESH_REUSED: {
    code: 'ERR-ARC-AUTH-19',
    status: HttpStatus.UNAUTHORIZED,
    message: 'Arc IDE sign-in was already renewed. Sign in again to continue.',
  },
  AUTH_DESKTOP_REVOKED: {
    code: 'ERR-ARC-AUTH-20',
    status: HttpStatus.UNAUTHORIZED,
    message: 'Arc IDE was disconnected. Sign in again to continue.',
  },
  AUTH_LIVE_HUB_NOT_CONFIGURED: {
    code: 'ERR-ARC-AUTH-23',
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message:
      'Live chat sign-in is not set up. Ask an administrator to configure Arc Hub.',
  },

  ACL_ADMIN_REQUIRED: {
    code: 'ERR-ARC-ACL-01',
    status: HttpStatus.FORBIDDEN,
    message: 'This action is limited to administrators.',
  },
  ACL_PROJECT_DENIED: {
    code: 'ERR-ARC-ACL-02',
    status: HttpStatus.FORBIDDEN,
    message:
      'You do not have access to this project. Ask an administrator to add you.',
  },
  ACL_NAME_FEEDBACK: {
    code: 'ERR-ARC-ACL-05',
    status: HttpStatus.FORBIDDEN,
    message:
      'Only the session owner or an administrator can change this session’s settings, run feedback rounds, pick finalists, or delete it.',
  },
  ACL_COMMENT_AUTHOR: {
    code: 'ERR-ARC-ACL-06',
    status: HttpStatus.FORBIDDEN,
    message: 'Only the person who wrote this comment can change or delete it.',
  },

  ANALYTICS_INVALID_RANGE: {
    code: 'ERR-ARC-ANALYTICS-01',
    status: HttpStatus.BAD_REQUEST,
    message:
      'That date range is not valid. Pick a From date that is on or before the To date.',
  },
  ANALYTICS_INVALID_BUG_FLAG: {
    code: 'ERR-ARC-ANALYTICS-02',
    status: HttpStatus.BAD_REQUEST,
    message:
      'That bug-flag dossier is not valid. Use primary REAL_DEFECT or INSUFFICIENT_EVIDENCE, secondary tags from regression, not_deployed, missing_evidence, missing_repro, and taskScore and flagScore as integers from 1 to 10.',
  },

  ORG_NOT_FOUND: {
    code: 'ERR-ARC-ORG-01',
    status: HttpStatus.NOT_FOUND,
    message:
      'That organization is not available. It may have been removed, or you do not have access.',
  },
  ORG_SLUG_TAKEN: {
    code: 'ERR-ARC-ORG-02',
    status: HttpStatus.CONFLICT,
    message: 'That organization slug is already in use. Choose a different one.',
  },
  ORG_USERS_NOT_FOUND: {
    code: 'ERR-ARC-ORG-03',
    status: HttpStatus.NOT_FOUND,
    message: 'One or more of those people could not be found. Refresh and try again.',
  },

  PROJ_NOT_FOUND: {
    code: 'ERR-ARC-PROJ-01',
    status: HttpStatus.NOT_FOUND,
    message:
      'That project is not available. It may have been removed, or you do not have access.',
  },
  PROJ_BULK_NOT_FOUND: {
    code: 'ERR-ARC-PROJ-02',
    status: HttpStatus.NOT_FOUND,
    message: 'One or more of those projects could not be found. Refresh and try again.',
  },
  PROJ_MISSING_FOR_TASK: {
    code: 'ERR-ARC-PROJ-03',
    status: HttpStatus.NOT_FOUND,
    message: 'This task is not linked to a project we can find. Refresh the board and try again.',
  },

  TASK_NOT_FOUND: {
    code: 'ERR-ARC-TASK-01',
    status: HttpStatus.NOT_FOUND,
    message:
      'That task is not available. It may have been removed, or you do not have access.',
  },
  TASK_INVALID_ID: {
    code: 'ERR-ARC-TASK-02',
    status: HttpStatus.BAD_REQUEST,
    message: 'That task id does not look right. Use a code like arc-1.',
  },
  TASK_SELF_PARENT: {
    code: 'ERR-ARC-TASK-03',
    status: HttpStatus.BAD_REQUEST,
    message: 'A task cannot be its own parent. Pick a different parent, or leave it empty.',
  },
  TASK_MOVE_WHILE_NESTED: {
    code: 'ERR-ARC-TASK-04',
    status: HttpStatus.BAD_REQUEST,
    message: 'Detach this subtask from its parent before moving it to another project.',
  },
  TASK_BUG_REASON_REQUIRED: {
    code: 'ERR-ARC-TASK-05',
    status: HttpStatus.BAD_REQUEST,
    message: 'Add a bug reason before marking this as a bug.',
  },
  TASK_PARENT_MISSING: {
    code: 'ERR-ARC-TASK-06',
    status: HttpStatus.BAD_REQUEST,
    message: 'That parent task is not in this project. Pick a parent from the same project.',
  },
  TASK_NESTED_SUBTASK: {
    code: 'ERR-ARC-TASK-07',
    status: HttpStatus.BAD_REQUEST,
    message: 'Subtasks cannot have their own subtasks. Attach this under the parent instead.',
  },
  TASK_COMMENT_NOT_FOUND: {
    code: 'ERR-ARC-TASK-08',
    status: HttpStatus.NOT_FOUND,
    message: 'That comment is gone. Refresh the task and try again.',
  },
  TASK_ASSIGNEE_INVALID: {
    code: 'ERR-ARC-TASK-09',
    status: HttpStatus.BAD_REQUEST,
    message:
      'That person cannot be assigned to this project. Pick a project member or an administrator, or leave it unassigned.',
  },

  GOAL_NOT_FOUND: {
    code: 'ERR-ARC-GOAL-01',
    status: HttpStatus.NOT_FOUND,
    message: 'We couldn’t find that goal. It may have been deleted.',
  },
  GOAL_SYSTEM_OTHER_PROJECT: {
    code: 'ERR-ARC-GOAL-02',
    status: HttpStatus.BAD_REQUEST,
    message: 'That system or feature is not part of this project.',
  },
  GOAL_WAITS_ITSELF: {
    code: 'ERR-ARC-GOAL-03',
    status: HttpStatus.BAD_REQUEST,
    message: 'A goal cannot wait for itself, directly or through other goals.',
  },
  GOAL_STEP_UNKNOWN: {
    code: 'ERR-ARC-GOAL-06',
    status: HttpStatus.BAD_REQUEST,
    message: 'A step can only wait for a step of the same goal. Name it by its title or number.',
  },
  GOAL_STEPS_CIRCLE: {
    code: 'ERR-ARC-GOAL-07',
    status: HttpStatus.BAD_REQUEST,
    message: 'These steps wait for each other, so none of them could start.',
  },
  JOB_ALREADY_HOLDING: {
    code: 'ERR-ARC-JOB-01',
    status: HttpStatus.CONFLICT,
    message: 'You already hold a job. Report it before you take another, or give each helper its own agent_label.',
  },
  JOB_NOT_HELD: {
    code: 'ERR-ARC-JOB-02',
    status: HttpStatus.CONFLICT,
    message: 'You no longer hold this job, so nothing was changed. Call take_job again before you report.',
  },
  JOB_COMMIT_REQUIRED: {
    code: 'ERR-ARC-JOB-03',
    status: HttpStatus.BAD_REQUEST,
    message: 'Send the commit of your work to finish a coding job.',
  },
  JOB_LINE_UNKNOWN: {
    code: 'ERR-ARC-JOB-04',
    status: HttpStatus.BAD_REQUEST,
    message: 'That finish line is not part of this goal.',
  },
  JOB_NOTE_UNCHECKED: {
    code: 'ERR-ARC-JOB-05',
    status: HttpStatus.CONFLICT,
    message: 'A learned note is not checked yet. Send a verdict for each in `checked`; another agent judges your own.',
  },
  JOB_VERDICT_REFUSED: {
    code: 'ERR-ARC-JOB-06',
    status: HttpStatus.CONFLICT,
    message: 'Only the second check judges a learned note, and never the run that wrote it or built the goal.',
  },
  JOB_NOTE_UNKNOWN: {
    code: 'ERR-ARC-JOB-07',
    status: HttpStatus.BAD_REQUEST,
    message: 'That learned note is not part of this goal.',
  },
  GOAL_OLD_BOARD: {
    code: 'ERR-ARC-GOAL-15',
    status: HttpStatus.CONFLICT,
    message: 'This project is still on the old board. Use its tasks, or bring it over to Goals first.',
  },
  GOAL_NEEDS_ANSWER: {
    code: 'ERR-ARC-GOAL-16',
    status: HttpStatus.CONFLICT,
    message: 'This goal still waits for a decision. It is Ready once that is answered.',
  },
  GOAL_BATCH_NOT_FOUND: {
    code: 'ERR-ARC-BATCH-01',
    status: HttpStatus.NOT_FOUND,
    message: 'We couldn’t find that batch.',
  },
  GOAL_BATCH_NOT_READY: {
    code: 'ERR-ARC-BATCH-02',
    status: HttpStatus.CONFLICT,
    message: 'Only ready goals can start.',
  },
  GOAL_BATCH_OTHER_PROJECT: {
    code: 'ERR-ARC-BATCH-03',
    status: HttpStatus.BAD_REQUEST,
    message: 'A batch holds goals of one project only.',
  },
  GOAL_TOO_MANY: {
    code: 'ERR-ARC-GOAL-04',
    status: HttpStatus.BAD_REQUEST,
    message: 'Save at most 50 goals at once.',
  },
  GOAL_CHANGED_SINCE: {
    code: 'ERR-ARC-GOAL-05',
    status: HttpStatus.CONFLICT,
    message: 'This changed in the meantime, so nothing was done. Look at it again.',
  },

  GOAL_LINK_OTHER_PROJECT: {
    code: 'ERR-ARC-LINK-01',
    status: HttpStatus.BAD_REQUEST,
    message: 'That was not found in this project, so it cannot be linked to the goal.',
  },

  NEED_INVALID: {
    code: 'ERR-ARC-GOAL-10',
    status: HttpStatus.BAD_REQUEST,
    message: 'That question or answer is not complete.',
  },
  NEED_NEW_BUILD: {
    code: 'ERR-ARC-GOAL-11',
    status: HttpStatus.CONFLICT,
    message: 'The screen changed. Look again.',
  },
  NEED_CLOSED: {
    code: 'ERR-ARC-GOAL-12',
    status: HttpStatus.CONFLICT,
    message: 'Someone already answered this question.',
  },
  NEED_READ: {
    code: 'ERR-ARC-GOAL-13',
    status: HttpStatus.CONFLICT,
    message: 'An agent already works with this answer. Change the rule instead.',
  },
  NEED_PERSON_ONLY: {
    code: 'ERR-ARC-GOAL-14',
    status: HttpStatus.FORBIDDEN,
    message: 'Only a person can do this, in Arc Todo.',
  },

  META_FIELD_TYPE: {
    code: 'ERR-ARC-META-01',
    status: HttpStatus.BAD_REQUEST,
    message: 'One of the coding fields needs to be text. Check the values and try again.',
  },
  META_FIELD_LENGTH: {
    code: 'ERR-ARC-META-02',
    status: HttpStatus.BAD_REQUEST,
    message: 'One of the coding fields is too long. Shorten it and try again.',
  },
  META_URL: {
    code: 'ERR-ARC-META-03',
    status: HttpStatus.BAD_REQUEST,
    message: 'That link needs to start with http:// or https://.',
  },
  META_COMMITS_TYPE: {
    code: 'ERR-ARC-META-04',
    status: HttpStatus.BAD_REQUEST,
    message: 'Commits need to be a list of text values.',
  },
  META_COMMITS_COUNT: {
    code: 'ERR-ARC-META-05',
    status: HttpStatus.BAD_REQUEST,
    message: 'Too many commits are listed. Keep it to 20 or fewer.',
  },
  META_COMMITS_EMPTY: {
    code: 'ERR-ARC-META-06',
    status: HttpStatus.BAD_REQUEST,
    message: 'Each commit entry needs some text.',
  },
  META_COMMITS_LENGTH: {
    code: 'ERR-ARC-META-07',
    status: HttpStatus.BAD_REQUEST,
    message: 'One of the commit values is too long. Shorten it and try again.',
  },
  META_UNKNOWN_FIELD: {
    code: 'ERR-ARC-META-08',
    status: HttpStatus.BAD_REQUEST,
    message: 'That coding field is not supported. Remove it and try again.',
  },
  META_CATEGORY: {
    code: 'ERR-ARC-META-09',
    status: HttpStatus.BAD_REQUEST,
    message: 'That category is not available. Pick one of the listed options.',
  },
  META_OBJECT: {
    code: 'ERR-ARC-META-10',
    status: HttpStatus.BAD_REQUEST,
    message: 'Task details need to be a set of fields, not a list or a single value.',
  },
  META_SIZE: {
    code: 'ERR-ARC-META-11',
    status: HttpStatus.BAD_REQUEST,
    message: 'Those task details are too large. Remove some fields and try again.',
  },
  META_CODING_ONLY: {
    code: 'ERR-ARC-META-12',
    status: HttpStatus.BAD_REQUEST,
    message: 'Extra coding fields are only available on coding tasks.',
  },

  FILE_REQUIRED: {
    code: 'ERR-ARC-FILE-01',
    status: HttpStatus.BAD_REQUEST,
    message: 'Choose a file to upload.',
  },
  FILE_EMPTY: {
    code: 'ERR-ARC-FILE-02',
    status: HttpStatus.BAD_REQUEST,
    message: 'That file is empty. Choose a file that has content.',
  },
  FILE_TOO_LARGE: {
    code: 'ERR-ARC-FILE-03',
    status: HttpStatus.BAD_REQUEST,
    message: 'That file is too large. Choose a smaller file and try again.',
  },
  FILE_EVIDENCE_TYPE: {
    code: 'ERR-ARC-FILE-04',
    status: HttpStatus.BAD_REQUEST,
    message: 'QA evidence needs to be an image or a video.',
  },
  FILE_STORAGE_UNAVAILABLE: {
    code: 'ERR-ARC-FILE-05',
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message:
      'File storage is not available right now. Try again, or ask an administrator to check MinIO.',
  },
  FILE_EVIDENCE_NOT_FOUND: {
    code: 'ERR-ARC-FILE-06',
    status: HttpStatus.NOT_FOUND,
    message: 'That evidence file is gone. Refresh the task and try again.',
  },
  FILE_CHECKLIST_ID: {
    code: 'ERR-ARC-FILE-07',
    status: HttpStatus.BAD_REQUEST,
    message: 'That checklist item id is too long.',
  },
  FILE_LOG_TYPE: {
    code: 'ERR-ARC-FILE-09',
    status: HttpStatus.BAD_REQUEST,
    message: 'QA session logs need to be a JSON file.',
  },
  FILE_LOG_NOT_FOUND: {
    code: 'ERR-ARC-FILE-10',
    status: HttpStatus.NOT_FOUND,
    message: 'That session log is gone. Refresh the task and try again.',
  },
  FILE_STORAGE_FULL: {
    code: 'ERR-ARC-FILE-11',
    status: HttpStatus.BAD_REQUEST,
    message: 'Storage is full. This image or video was not saved.',
  },
  NAME_TITLE_REQUIRED: {
    code: 'ERR-ARC-NAME-01',
    status: HttpStatus.BAD_REQUEST,
    message: 'Enter a session name to continue.',
  },
  NAME_INVALID_GOAL: {
    code: 'ERR-ARC-NAME-02',
    status: HttpStatus.BAD_REQUEST,
    message: 'That naming goal is not available. Pick one of the listed options.',
  },
  NAME_SESSION_NOT_FOUND: {
    code: 'ERR-ARC-NAME-03',
    status: HttpStatus.NOT_FOUND,
    message:
      'That naming session is not available. It may have been removed, or you do not have access.',
  },
  NAME_REQUIRED: {
    code: 'ERR-ARC-NAME-04',
    status: HttpStatus.BAD_REQUEST,
    message: 'Enter a name to check.',
  },
  NAME_CHECK_FIRST: {
    code: 'ERR-ARC-NAME-05',
    status: HttpStatus.BAD_REQUEST,
    message: 'Check the name first, then open domain history.',
  },
  NAME_CANDIDATE_NOT_FOUND: {
    code: 'ERR-ARC-NAME-06',
    status: HttpStatus.NOT_FOUND,
    message: 'That name candidate is gone. Refresh the session and try again.',
  },
  NAME_ROUND_SIZE: {
    code: 'ERR-ARC-NAME-07',
    status: HttpStatus.BAD_REQUEST,
    message: 'Select 2 to 5 candidates for this feedback round.',
  },
  NAME_ROUND_UNKNOWN: {
    code: 'ERR-ARC-NAME-08',
    status: HttpStatus.BAD_REQUEST,
    message: 'One of those candidates is not in this session. Refresh and try again.',
  },
  NAME_ROUND_OPEN: {
    code: 'ERR-ARC-NAME-09',
    status: HttpStatus.BAD_REQUEST,
    message: 'A feedback round is already open. Close it before starting another.',
  },
  NAME_ROUND_NOT_FOUND: {
    code: 'ERR-ARC-NAME-10',
    status: HttpStatus.NOT_FOUND,
    message: 'That feedback round is gone. Refresh the session and try again.',
  },
  NAME_ROUND_CLOSED: {
    code: 'ERR-ARC-NAME-11',
    status: HttpStatus.BAD_REQUEST,
    message: 'This feedback round is already closed.',
  },
  NAME_CANDIDATE_NOT_IN_ROUND: {
    code: 'ERR-ARC-NAME-12',
    status: HttpStatus.BAD_REQUEST,
    message: 'That candidate is not part of this feedback round.',
  },
  NAME_HANDLES_NOT_KEPT: {
    code: 'ERR-ARC-NAME-13',
    status: HttpStatus.BAD_REQUEST,
    message:
      'Check social handles only after keeping this name on the shortlist.',
  },
  NAME_BATCH_SIZE: {
    code: 'ERR-ARC-NAME-14',
    status: HttpStatus.BAD_REQUEST,
    message: 'Start a batch with 10 to 20 new names.',
  },
  NAME_BATCH_UNKNOWN: {
    code: 'ERR-ARC-NAME-15',
    status: HttpStatus.BAD_REQUEST,
    message: 'One of those names is not in this session. Refresh and try again.',
  },
  NAME_BATCH_ALREADY: {
    code: 'ERR-ARC-NAME-16',
    status: HttpStatus.BAD_REQUEST,
    message: 'One of those names is already in a batch. Pick names that are still waiting.',
  },
  NAME_BATCH_OPEN: {
    code: 'ERR-ARC-NAME-17',
    status: HttpStatus.BAD_REQUEST,
    message: 'A batch is already open. Crown its winner before starting another.',
  },
  NAME_BATCH_DECIDED: {
    code: 'ERR-ARC-NAME-18',
    status: HttpStatus.BAD_REQUEST,
    message: 'This batch already has a winner.',
  },
  NAME_BATCH_NOT_FOUND: {
    code: 'ERR-ARC-NAME-19',
    status: HttpStatus.NOT_FOUND,
    message: 'That batch is gone. Refresh the session and try again.',
  },
  NAME_BATCH_WINNER: {
    code: 'ERR-ARC-NAME-20',
    status: HttpStatus.BAD_REQUEST,
    message: 'Pick a winner from the names in this batch.',
  },
  NAME_BALLOT_INCOMPLETE: {
    code: 'ERR-ARC-NAME-21',
    status: HttpStatus.BAD_REQUEST,
    message:
      'This ballot is incomplete. Add a Pass, Like or Love for every name, and how you would spell it plus what you think it does for every name you did not Pass.',
  },
  NAME_FINALISTS: {
    code: 'ERR-ARC-NAME-22',
    status: HttpStatus.BAD_REQUEST,
    message: 'Pick exactly two names from this batch as finalists.',
  },
  NAME_FINALISTS_ROUND_OPEN: {
    code: 'ERR-ARC-NAME-23',
    status: HttpStatus.BAD_REQUEST,
    message: 'Close the feedback round before picking finalists.',
  },
  NAME_BELOW_TOP: {
    code: 'ERR-ARC-NAME-24',
    status: HttpStatus.BAD_REQUEST,
    message:
      'Write a reason to recommend a name that is not the top result.',
  },
  NAME_PARTICIPATION_INVALID: {
    code: 'ERR-ARC-NAME-25',
    status: HttpStatus.BAD_REQUEST,
    message: 'Choose on your own or with your team.',
  },
  NAME_PARTICIPATION_ROUND_OPEN: {
    code: 'ERR-ARC-NAME-26',
    status: HttpStatus.BAD_REQUEST,
    message:
      'A team round is open. Close it before switching to choosing on your own.',
  },
  NAME_PARTICIPATION_SOLO: {
    code: 'ERR-ARC-NAME-27',
    status: HttpStatus.BAD_REQUEST,
    message: 'Switch this session to team before opening a voting round.',
  },

  DIAG_TITLE_REQUIRED: {
    code: 'ERR-ARC-DIAG-01',
    status: HttpStatus.BAD_REQUEST,
    message: 'Enter a diagram name to continue.',
  },
  DIAG_NOT_FOUND: {
    code: 'ERR-ARC-DIAG-02',
    status: HttpStatus.NOT_FOUND,
    message:
      'That diagram is not available. It may have been removed, or you do not have access.',
  },
  DIAG_WIREFRAME_MISSING: {
    code: 'ERR-ARC-DIAG-03',
    status: HttpStatus.BAD_REQUEST,
    message: 'That wireframe is not in this project. Open it from Wireframes instead.',
  },

  QA_INVALID_URL: {
    code: 'ERR-ARC-QA-01',
    status: HttpStatus.BAD_REQUEST,
    message:
      'That environment URL is not valid. Use an http or https address.',
  },
  QA_INVALID_PROFILE: {
    code: 'ERR-ARC-QA-02',
    status: HttpStatus.BAD_REQUEST,
    message:
      'QA info could not be saved. Check environment names and URLs, and give each test user a label.',
  },
  QA_LOGIN_KEY_MISSING: {
    code: 'ERR-ARC-QA-06',
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message:
      'Saved passwords are not set up on this server. An administrator has to set TEST_LOGIN_KEY.',
  },
  QA_LOGIN_NOT_TEST: {
    code: 'ERR-ARC-QA-07',
    status: HttpStatus.BAD_REQUEST,
    message: 'Only test addresses keep a password.',
  },
  QA_LOGIN_INVALID: {
    code: 'ERR-ARC-QA-08',
    status: HttpStatus.BAD_REQUEST,
    message: 'A test login needs a label, a user and a password.',
  },
  QA_LOGIN_NOT_FOUND: {
    code: 'ERR-ARC-QA-09',
    status: HttpStatus.NOT_FOUND,
    message: 'That test login is no longer saved. Reload the page.',
  },
  QA_LOGIN_UNREADABLE: {
    code: 'ERR-ARC-QA-10',
    status: HttpStatus.CONFLICT,
    message: 'That saved password cannot be opened. Save it again.',
  },
  QA_QUEUE_PROJECT_CONFLICT: {
    code: 'ERR-ARC-QA-03',
    status: HttpStatus.CONFLICT,
    message:
      'Your QA queue already has tasks from another project. Confirm switching projects to replace that batch, or keep the current queue.',
  },
  QA_QUEUE_DUPLICATE: {
    code: 'ERR-ARC-QA-04',
    status: HttpStatus.CONFLICT,
    message: 'That task is already in your QA queue.',
  },
  QA_QUEUE_ITEM_NOT_FOUND: {
    code: 'ERR-ARC-QA-05',
    status: HttpStatus.NOT_FOUND,
    message: 'That task is not in your QA queue. Refresh and try again.',
  },

  WIRE_TITLE_REQUIRED: {
    code: 'ERR-ARC-WIRE-01',
    status: HttpStatus.BAD_REQUEST,
    message: 'Enter a wireframe name to continue.',
  },
  WIRE_NOT_FOUND: {
    code: 'ERR-ARC-WIRE-02',
    status: HttpStatus.NOT_FOUND,
    message:
      'That wireframe is not available. It may have been removed, or you do not have access.',
  },
  WIRE_INVALID_HTML: {
    code: 'ERR-ARC-WIRE-03',
    status: HttpStatus.BAD_REQUEST,
    message: 'That wireframe HTML could not be saved. Check the markup and try again.',
  },

  WIRE_STALE_REVISION: {
    code: 'ERR-ARC-WIRE-04',
    status: HttpStatus.CONFLICT,
    message: 'This wireframe changed since you read it. Read it again and retry.',
  },
  WIRE_EDIT_REJECTED: {
    code: 'ERR-ARC-WIRE-05',
    status: HttpStatus.BAD_REQUEST,
    message: 'That wireframe edit could not be applied.',
  },
  WIRE_READ_OPTIONS: {
    code: 'ERR-ARC-WIRE-06',
    status: HttpStatus.BAD_REQUEST,
    message: 'Those wireframe read options are not valid.',
  },

  VIDEO_TITLE_REQUIRED: {
    code: 'ERR-ARC-VIDEO-01',
    status: HttpStatus.BAD_REQUEST,
    message: 'Enter a video name to continue.',
  },
  VIDEO_NOT_FOUND: {
    code: 'ERR-ARC-VIDEO-02',
    status: HttpStatus.NOT_FOUND,
    message:
      'That video is not available. It may have been removed, or you do not have access.',
  },
  VIDEO_INVALID_EDIT_STATE: {
    code: 'ERR-ARC-VIDEO-03',
    status: HttpStatus.BAD_REQUEST,
    message: 'That video edit could not be saved. Reload the editor and try again.',
  },
  VIDEO_FILE_TYPE: {
    code: 'ERR-ARC-VIDEO-04',
    status: HttpStatus.BAD_REQUEST,
    message: 'That file type is not supported for this video.',
  },
  VIDEO_FILE_NOT_FOUND: {
    code: 'ERR-ARC-VIDEO-05',
    status: HttpStatus.NOT_FOUND,
    message: 'That video file has not been uploaded yet.',
  },
  VIDEO_FILE_KIND: {
    code: 'ERR-ARC-VIDEO-06',
    status: HttpStatus.BAD_REQUEST,
    message: 'Unknown video file kind.',
  },

  USER_USERNAME_TAKEN: {
    code: 'ERR-ARC-USER-01',
    status: HttpStatus.CONFLICT,
    message: 'That username is already taken. Choose a different one.',
  },
  USER_PASSWORD_REQUIRED: {
    code: 'ERR-ARC-USER-02',
    status: HttpStatus.BAD_REQUEST,
    message: 'Enter a password for this user.',
  },
  USER_NOT_FOUND: {
    code: 'ERR-ARC-USER-03',
    status: HttpStatus.NOT_FOUND,
    message: 'That user is gone. Refresh the list and try again.',
  },
  USER_SELF_ADMIN: {
    code: 'ERR-ARC-USER-04',
    status: HttpStatus.BAD_REQUEST,
    message: 'You cannot remove your own administrator access.',
  },
  USER_SELF_DELETE: {
    code: 'ERR-ARC-USER-05',
    status: HttpStatus.BAD_REQUEST,
    message: 'You cannot delete your own account.',
  },
  USER_SSO_TAKEN: {
    code: 'ERR-ARC-USER-06',
    status: HttpStatus.CONFLICT,
    message: 'That Google email is already assigned to another user.',
  },

  CHAT_CONVERSATION_NOT_FOUND: {
    code: 'ERR-ARC-CHAT-07',
    status: HttpStatus.NOT_FOUND,
    message: 'That conversation is gone. Start a new chat and try again.',
  },
  CHAT_ORG_REQUIRED: {
    code: 'ERR-ARC-CHAT-08',
    status: HttpStatus.BAD_REQUEST,
    message: 'Choose an organization before choosing a project for this chat.',
  },
  CHAT_API_KEY_MISSING: {
    code: 'ERR-ARC-CHAT-09',
    status: HttpStatus.NOT_FOUND,
    message:
      'The chatbot API key is not set. Add it in Settings before testing the chatbot.',
  },
  CHAT_SETTINGS_NOT_FOUND: {
    code: 'ERR-ARC-CHAT-10',
    status: HttpStatus.NOT_FOUND,
    message: 'Chatbot settings are not available. Refresh Settings and try again.',
  },

  MCP_TOOL_NOT_FOUND: {
    code: 'ERR-ARC-MCP-01',
    status: HttpStatus.NOT_FOUND,
    message: 'That MCP tool is not in the catalog. Refresh Settings and try again.',
  },

  SEO_INVALID_HOST: {
    code: 'ERR-ARC-SEO-01',
    status: HttpStatus.BAD_REQUEST,
    message: 'Enter a site address to continue.',
  },
  SEO_SSRF_BLOCKED: {
    code: 'ERR-ARC-SEO-02',
    status: HttpStatus.BAD_REQUEST,
    message:
      'That address is not allowed to be crawled. Use a public http(s) site.',
  },
  SEO_ROBOTS_DISALLOWED: {
    code: 'ERR-ARC-SEO-03',
    status: HttpStatus.BAD_REQUEST,
    message: "The site's robots.txt disallows this crawl.",
  },
  SEO_CRAWL_FAILED: {
    code: 'ERR-ARC-SEO-04',
    status: HttpStatus.BAD_GATEWAY,
    message: 'The crawl did not finish. Try again in a moment.',
  },
  SEO_CHROME_MISSING: {
    code: 'ERR-ARC-SEO-05',
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message:
      'Chrome is not available on the server for Lighthouse. Ask an administrator.',
  },
  SEO_GSC_NOT_CONNECTED: {
    code: 'ERR-ARC-SEO-06',
    status: HttpStatus.BAD_REQUEST,
    message: 'Connect Search Console for this site first.',
  },
  SEO_GSC_OAUTH_FAILED: {
    code: 'ERR-ARC-SEO-07',
    status: HttpStatus.UNAUTHORIZED,
    message:
      'Search Console sign-in did not complete. Try Connect Search Console again.',
  },
  SEO_SITE_NOT_FOUND: {
    code: 'ERR-ARC-SEO-08',
    status: HttpStatus.NOT_FOUND,
    message: 'That SEO site was not found. Refresh the project and try again.',
  },
  SEO_AUDIT_NOT_FOUND: {
    code: 'ERR-ARC-SEO-09',
    status: HttpStatus.NOT_FOUND,
    message: 'That audit run was not found. Refresh and try again.',
  },
  SEO_AUDIT_BUSY: {
    code: 'ERR-ARC-SEO-10',
    status: HttpStatus.CONFLICT,
    message: 'An audit is already running. Wait for it to finish.',
  },
  SEO_GSC_NOT_CONFIGURED: {
    code: 'ERR-ARC-SEO-11',
    status: HttpStatus.BAD_REQUEST,
    message:
      'Search Console OAuth is not set up on the server. Ask an administrator.',
  },
  SEO_TOO_MANY_OFFERINGS: {
    code: 'ERR-ARC-SEO-12',
    status: HttpStatus.BAD_REQUEST,
    message:
      'A site can keep at most five offerings. Remove one and try again.',
  },

  PUSH_NOT_CONFIGURED: {
    code: 'ERR-ARC-PUSH-01',
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message:
      'Browser notifications are not set up. Ask an administrator to configure Web Push.',
  },

  DEVICE_HUB_NOT_CONFIGURED: {
    code: 'ERR-ARC-DEV-01',
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message:
      'Machine control is not set up. Ask an administrator to configure Arc Hub.',
  },
  DEVICE_ACTION_REFUSED: {
    code: 'ERR-ARC-DEV-02',
    status: HttpStatus.BAD_REQUEST,
    message: 'That machine action is not allowed.',
  },
  DEVICE_NOT_FOUND: {
    code: 'ERR-ARC-DEV-03',
    status: HttpStatus.NOT_FOUND,
    message:
      'That device is not available. It may have been revoked, or you do not have access.',
  },
  DEVICE_INTERNAL_NOT_CONFIGURED: {
    code: 'ERR-ARC-DEV-04',
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message:
      'The device service is not set up. Ask an administrator to configure it.',
  },
  DEVICE_INTERNAL_UNAUTHORIZED: {
    code: 'ERR-ARC-DEV-05',
    status: HttpStatus.UNAUTHORIZED,
    message: 'This service credential is not valid.',
  },

  METRICS_NOT_CONFIGURED: {
    code: 'ERR-ARC-METRICS-01',
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message:
      'The metrics service is not set up. Ask an administrator to configure it.',
  },
  METRICS_UNAVAILABLE: {
    code: 'ERR-ARC-METRICS-02',
    status: HttpStatus.BAD_GATEWAY,
    message: 'The metrics service is unavailable. Try again in a moment.',
  },
  METRICS_NOT_FOUND: {
    code: 'ERR-ARC-METRICS-03',
    status: HttpStatus.NOT_FOUND,
    message:
      'That metrics item is not available. It may have been removed, or you do not have access.',
  },

  CLOUD_NOT_CONFIGURED: {
    code: 'ERR-ARC-CLOUD-01',
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message:
      'The cloud service is not set up. Ask an administrator to configure it.',
  },
  CLOUD_UNAVAILABLE: {
    code: 'ERR-ARC-CLOUD-02',
    status: HttpStatus.BAD_GATEWAY,
    message: 'The cloud service is unavailable. Try again in a moment.',
  },
  CLOUD_NOT_FOUND: {
    code: 'ERR-ARC-CLOUD-03',
    status: HttpStatus.NOT_FOUND,
    message:
      'That cloud server is not available. It may have been removed, or you do not have access.',
  },

  OBSERVER_NOT_CONFIGURED: {
    code: 'ERR-ARC-OBS-01',
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message:
      'The logs service is not set up. Ask an administrator to configure it.',
  },
  OBSERVER_UNAVAILABLE: {
    code: 'ERR-ARC-OBS-02',
    status: HttpStatus.BAD_GATEWAY,
    message: 'The logs service is unavailable. Try again in a moment.',
  },
  OBSERVER_NOT_FOUND: {
    code: 'ERR-ARC-OBS-03',
    status: HttpStatus.NOT_FOUND,
    message:
      'That logs item is not available. It may have been removed, or you do not have access.',
  },

  CONTROL_NOT_FOUND: {
    code: 'ERR-ARC-CTRL-01',
    status: HttpStatus.NOT_FOUND,
    message:
      'That PC is not available. It may have been revoked, or you do not have access.',
  },
  CONTROL_TOKEN_INVALID: {
    code: 'ERR-ARC-CTRL-02',
    status: HttpStatus.UNAUTHORIZED,
    message: 'That machine credential is not valid.',
  },
  CONTROL_REVOKED: {
    code: 'ERR-ARC-CTRL-03',
    status: HttpStatus.FORBIDDEN,
    message: 'This PC was revoked. Connect it again to keep using it.',
  },
  CONTROL_DENIED: {
    code: 'ERR-ARC-CTRL-04',
    status: HttpStatus.FORBIDDEN,
    message: 'Only the owner can control this PC.',
  },
  CONTROL_SESSION_CONFLICT: {
    code: 'ERR-ARC-CTRL-05',
    status: HttpStatus.CONFLICT,
    message: 'This PC already has an active control session.',
  },
  CONTROL_SESSION_NOT_FOUND: {
    code: 'ERR-ARC-CTRL-06',
    status: HttpStatus.NOT_FOUND,
    message: 'That control session is no longer active.',
  },
  CONTROL_DISABLED: {
    code: 'ERR-ARC-CTRL-07',
    status: HttpStatus.FORBIDDEN,
    message: 'Remote control is not turned on for this PC.',
  },
  CONTROL_PAUSED: {
    code: 'ERR-ARC-CTRL-08',
    status: HttpStatus.FORBIDDEN,
    message: 'This PC is paused.',
  },
  CONTROL_CODE_INVALID: {
    code: 'ERR-ARC-CTRL-09',
    status: HttpStatus.UNAUTHORIZED,
    message: 'That connect code is not valid. Start the connection again.',
  },
  CONTROL_CODE_EXPIRED: {
    code: 'ERR-ARC-CTRL-10',
    status: HttpStatus.UNAUTHORIZED,
    message: 'That connect code expired. Start the connection again.',
  },
  CONTROL_CODE_REUSED: {
    code: 'ERR-ARC-CTRL-11',
    status: HttpStatus.UNAUTHORIZED,
    message: 'That connect code was already used. Start the connection again.',
  },
  CONTROL_VERIFIER: {
    code: 'ERR-ARC-CTRL-12',
    status: HttpStatus.UNAUTHORIZED,
    message: 'The PC could not confirm this connection. Start it again.',
  },
  CONTROL_INTERNAL_NOT_CONFIGURED: {
    code: 'ERR-ARC-CTRL-13',
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message:
      'The machine control service is not set up. Ask an administrator to configure it.',
  },
  CONTROL_INTERNAL_UNAUTHORIZED: {
    code: 'ERR-ARC-CTRL-14',
    status: HttpStatus.UNAUTHORIZED,
    message: 'This service credential is not valid.',
  },
  CONTROL_USAGE_USER_MISMATCH: {
    code: 'ERR-ARC-CTRL-15',
    status: HttpStatus.FORBIDDEN,
    message: 'Usage can only be reported for your own account.',
  },
  // Computer chats (#arc-1425). The sentences of the PC's refusals are repeated here:
  // nothing the PC says travels through an exception.
  CHAT_PC_OFFLINE: {
    code: 'ERR-ARC-CTRL-16',
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message: 'This PC is not connected right now.',
  },
  CHAT_PC_OUTDATED: {
    code: 'ERR-ARC-CTRL-17',
    status: HttpStatus.CONFLICT,
    message: 'Update Arc Windows on this PC to use Computer chats.',
  },
  CHAT_NO_ANSWER: {
    code: 'ERR-ARC-CTRL-18',
    status: HttpStatus.GATEWAY_TIMEOUT,
    message: 'The PC did not answer. Try again: a message is never run twice.',
  },
  CHATS_OFF: {
    code: 'ERR-ARC-CTRL-19',
    status: HttpStatus.FORBIDDEN,
    message: 'Computer chats is off on this PC. Turn it on in Arc Windows.',
  },
  CHAT_NOT_FOUND: {
    code: 'ERR-ARC-CTRL-20',
    status: HttpStatus.NOT_FOUND,
    message: 'This chat is not on this PC.',
  },
  CHAT_REFUSED_PAUSED: {
    code: 'ERR-ARC-CTRL-21',
    status: HttpStatus.CONFLICT,
    message: 'Arc Windows is paused. Resume it at the PC first.',
  },
  CHAT_REFUSED_TOO_OLD: {
    code: 'ERR-ARC-CTRL-22',
    status: HttpStatus.CONFLICT,
    message: 'The message came too late, or the clock of this PC is wrong. Nothing was started.',
  },
  CHAT_REFUSED_BAD_REQUEST: {
    code: 'ERR-ARC-CTRL-23',
    status: HttpStatus.CONFLICT,
    message: 'This version of Arc Windows cannot do that. Update it on this PC.',
  },
  CHAT_REFUSED_TEXT_TOO_LONG: {
    code: 'ERR-ARC-CTRL-24',
    status: HttpStatus.CONFLICT,
    message: 'The message is too long.',
  },
  CHAT_REFUSED_PROJECT_NOT_ALLOWED: {
    code: 'ERR-ARC-CTRL-25',
    status: HttpStatus.CONFLICT,
    message: 'This project is not allowed on this PC. Allow it on the Goals page of Arc Windows.',
  },
  CHAT_REFUSED_FOLDER_MISSING: {
    code: 'ERR-ARC-CTRL-26',
    status: HttpStatus.CONFLICT,
    message: 'The folder of this project cannot be used any more. Set it again in Arc Windows.',
  },
  CHAT_REFUSED_AI_MISSING: {
    code: 'ERR-ARC-CTRL-27',
    status: HttpStatus.CONFLICT,
    message: 'This AI is not installed on this PC.',
  },
  CHAT_REFUSED_CHAT_BUSY: {
    code: 'ERR-ARC-CTRL-28',
    status: HttpStatus.CONFLICT,
    message: 'The AI is still answering. Wait or stop it first.',
  },
  CHAT_REFUSED_READ_ONLY: {
    code: 'ERR-ARC-CTRL-29',
    status: HttpStatus.CONFLICT,
    message: 'Answer this chat at the PC.',
  },
  CHAT_REFUSED_NO_STOP_KEY: {
    code: 'ERR-ARC-CTRL-30',
    status: HttpStatus.CONFLICT,
    message: 'The Esc key cannot stop the AI right now, so nothing was started.',
  },
  CHAT_REFUSED_NOT_SAVED: {
    code: 'ERR-ARC-CTRL-31',
    status: HttpStatus.CONFLICT,
    message: 'The chat could not be saved on this PC, so nothing was started.',
  },
  CHAT_REFUSED_QUESTION_OVER: {
    code: 'ERR-ARC-CTRL-32',
    status: HttpStatus.CONFLICT,
    message: 'This question is already answered or over.',
  },
  CHAT_REFUSED_MODE_NOT_CHANGED: {
    code: 'ERR-ARC-CTRL-33',
    status: HttpStatus.CONFLICT,
    message: 'The AI could not change the mode. It stays as it was.',
  },
  CHAT_REFUSED_CHAT_CLOSED: {
    code: 'ERR-ARC-CTRL-34',
    status: HttpStatus.CONFLICT,
    message: 'This chat was closed at the PC. Your message was not sent.',
  },
  CHAT_REFUSED_NOT_TAKEN: {
    code: 'ERR-ARC-CTRL-35',
    status: HttpStatus.CONFLICT,
    message: 'The chat at the PC did not take your message. It was not sent.',
  },

  VAL_REQUEST: {
    code: 'ERR-ARC-VAL-01',
    status: HttpStatus.BAD_REQUEST,
    message: 'Some fields need a closer look. Check what you entered and try again.',
  },

  DISC_NOT_FOUND: {
    code: 'ERR-ARC-DISC-01',
    status: HttpStatus.NOT_FOUND,
    message: 'That discussion page was not found, or you cannot open its project.',
  },
  DISC_STALE_REVISION: {
    code: 'ERR-ARC-DISC-02',
    status: HttpStatus.CONFLICT,
    message: 'This page changed since your last read. Read it again and retry.',
  },
  DISC_INVALID: {
    code: 'ERR-ARC-DISC-03',
    status: HttpStatus.BAD_REQUEST,
    message: 'That page or answer is not valid.',
  },

  IDEA_NOT_FOUND: {
    code: 'ERR-ARC-IDEA-01',
    status: HttpStatus.NOT_FOUND,
    message: 'That idea was not found, or you cannot open its project.',
  },
  IDEA_STALE_REVISION: {
    code: 'ERR-ARC-IDEA-02',
    status: HttpStatus.CONFLICT,
    message: 'This idea changed since your last read. Read it again and retry.',
  },
  IDEA_NOT_OPEN: {
    code: 'ERR-ARC-IDEA-03',
    status: HttpStatus.CONFLICT,
    message: 'This idea is not open any more, so it cannot be changed.',
  },
  IDEA_TALK_FULL: {
    code: 'ERR-ARC-IDEA-04',
    status: HttpStatus.CONFLICT,
    message: 'This side has spoken three times. It can go on after a person writes on the idea.',
  },
  IDEA_INVALID: {
    code: 'ERR-ARC-IDEA-05',
    status: HttpStatus.BAD_REQUEST,
    message: 'That idea is not valid.',
  },

  NEWS_NOT_FOUND: {
    code: 'ERR-ARC-NEWS-01',
    status: HttpStatus.NOT_FOUND,
    message: 'That news entry was not found, or you cannot open its project.',
  },
  NEWS_EDIT_DENIED: {
    code: 'ERR-ARC-NEWS-02',
    status: HttpStatus.FORBIDDEN,
    message: 'Only the person who wrote this or an administrator can change it.',
  },

  SYS_UNEXPECTED: {
    code: 'ERR-ARC-SYS-01',
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message:
      'Something went wrong on our side. Try again, or ask an administrator if it keeps happening.',
  },
  SYS_NOT_FOUND: {
    code: 'ERR-ARC-SYS-02',
    status: HttpStatus.NOT_FOUND,
    message:
      'That item is not available. It may have been removed, or you do not have access.',
  },
  SYS_CONFLICT: {
    code: 'ERR-ARC-SYS-03',
    status: HttpStatus.CONFLICT,
    message: 'That change conflicts with something already saved. Refresh and try again.',
  },
  SYS_UNAVAILABLE: {
    code: 'ERR-ARC-SYS-04',
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message: 'This service is unavailable right now. Try again in a moment.',
  },

  AGENT_RUN_NOT_FOUND: {
    code: 'ERR-ARC-AGENT-01',
    status: HttpStatus.NOT_FOUND,
    message: 'That agent is no longer working in this project.',
  },
  AGENT_RUN_OWNER_ONLY: {
    code: 'ERR-ARC-AGENT-02',
    status: HttpStatus.FORBIDDEN,
    message: 'Only the person whose account the agent uses can stop or redirect it.',
  },
  AGENT_REDIRECT_TEXT_REQUIRED: {
    code: 'ERR-ARC-AGENT-03',
    status: HttpStatus.BAD_REQUEST,
    message: 'Write what the agent should do instead.',
  },
  GOAL_SWITCH_BLOCKED: {
    code: 'ERR-ARC-SWITCH-01',
    status: HttpStatus.CONFLICT,
    message: 'Some open cards are not in Goals yet. Look at the list, then try again.',
  },
  GOAL_IMPORT_ON_GOALS: {
    code: 'ERR-ARC-SWITCH-02',
    status: HttpStatus.CONFLICT,
    message: 'Go back to the old board before undoing the import.',
  },
  GOAL_IMPORT_NOT_FOUND: {
    code: 'ERR-ARC-IMPORT-01',
    status: HttpStatus.NOT_FOUND,
    message: 'That import is not in this project.',
  },
  GOAL_IMPORT_UNDONE: {
    code: 'ERR-ARC-IMPORT-02',
    status: HttpStatus.CONFLICT,
    message: 'That import was already undone.',
  },
} as const satisfies Record<string, AppErrorDef>;

export type AppErrorKey = keyof typeof APP_ERRORS;

export class AppHttpException extends HttpException {
  readonly appCode: string;

  constructor(
    def: AppErrorDef,
    message = def.message,
    extra?: Record<string, unknown>,
  ) {
    super(
      {
        statusCode: def.status,
        code: def.code,
        message,
        ...extra,
      },
      def.status,
    );
    this.appCode = def.code;
  }
}

export function appError(
  key: AppErrorKey,
  message?: string,
  extra?: Record<string, unknown>,
): AppHttpException {
  const def = APP_ERRORS[key];
  return new AppHttpException(def, message ?? def.message, extra);
}

export function isAppErrorPayload(
  value: unknown,
): value is { statusCode: number; code: string; message: string } {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const payload = value as { code?: unknown; message?: unknown; statusCode?: unknown };
  return (
    typeof payload.code === 'string' &&
    typeof payload.message === 'string' &&
    typeof payload.statusCode === 'number'
  );
}
