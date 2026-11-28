import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Enums as CoreEnums } from '@cornerstonejs/core';
import { annotation as csAnnotation } from '@cornerstonejs/tools';

import { useCustomParams } from '@ohif/app/src/hooks/useCustomParams';
import {
  apiCall,
  apiService,
  buildFellowshipBody,
  buildFellowshipQuery,
  DicomMetadataStore,
  encrypt,
  HangingProtocolService,
  HTTP_STATUS,
  Types,
} from '@ohif/core';
import {
  ACRDisplay,
  Button,
  CaseHistoryModal,
  ReportModal,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  getModalityConfig,
  getQuestionModalConfig,
  IconPresentationProvider,
  Icons,
  InstructionModal,
  LexaReportingPanel,
  Onboarding,
  OverlayFieldsModal,
  QuestionAnswerModal,
  RecallModal,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  ToolButton,
  useModal,
} from '@ohif/ui-next';
import { useAppConfig } from '@state';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import SidePanelWithServices from '../Components/SidePanelWithServices';
import { useUIStateStore } from '../stores/useUIStateStore';
import { useOverlayFieldsStore } from '../stores/useOverlayFieldsStore';
import useResizablePanels from './ResizablePanelsHook';
import ViewerHeader from './ViewerHeader';

const resizableHandleClassName = 'mt-[1px] bg-black';

function ViewerLayout({
  // From Extension Module Params
  extensionManager,
  servicesManager,
  hotkeysManager,
  commandsManager,
  // From Modes
  viewports,
  ViewportGridComp,
  leftPanelClosed = false,
  rightPanelClosed = false,
  leftPanelResizable = false,
  rightPanelResizable = false,
}: withAppTypes): React.FunctionComponent {
  const [appConfig] = useAppConfig();

  const {
    panelService,
    hangingProtocolService,
    customizationService,
    displaySetService,
    cornerstoneViewportService,
  } = servicesManager.services;
  // Use the app config flag as originally intended; do not force a loader on.
  const [showLoadingIndicator, setShowLoadingIndicator] = useState(appConfig.showLoadingIndicator);

  const hasPanels = useCallback(
    (side): boolean => !!panelService.getPanels(side).length,
    [panelService]
  );

  const [hasRightPanels, setHasRightPanels] = useState(hasPanels('right'));
  const [hasLeftPanels, setHasLeftPanels] = useState(hasPanels('left'));
  const [leftPanelClosedState, setLeftPanelClosed] = useState(true);
  const [rightPanelClosedState, setRightPanelClosed] = useState(true);
  const [showMeasurementModal, setShowMeasurementModal] = useState(false);
  const [currentMeasurementUid, setCurrentMeasurementUid] = useState<string | null>(null);
  const modalitySlug = useUIStateStore(state => state.uiState.modalitySlug as string | null);
  const subSpecialitySlug = useUIStateStore(
    state => state.uiState.subSpecialitySlug as string | null
  );
  const acrConfig = useMemo(
    () => getModalityConfig(subSpecialitySlug, modalitySlug),
    [subSpecialitySlug, modalitySlug]
  );
  const [studentAcrValues, setStudentAcrValues] = useState(acrConfig.defaultValues);
  const [facultyAcrValues, setFacultyAcrValues] = useState(acrConfig.defaultValues);
  // Bump this to re-run the annotation/ACR backend fetch (see the
  // `getToolMapping` / `getAcrValues` useEffect below). The toolbar
  // Reset command writes to `window.__reloadSavedAnnotations` (registered
  // in a side-effect below) so it can clear all in-memory annotations
  // and then ask us to repopulate them from the DB. This mirrors the
  // "ephemeral local annotations are cleared on Reset; DB-saved ones
  // are re-fetched" behaviour the user asked for.
  const [annotationsReloadKey, setAnnotationsReloadKey] = useState(0);
  // Auto-save plumbing for studentAcrValues. The two refs together gate
  // the auto-save useEffect below so we never (a) save the initial
  // backend fetch right back to the backend, and (b) re-save values that
  // were just persisted by the ACR modal's manual Save (avoids double
  // round-trips). Both refs are updated *before* a setStudentAcrValues
  // call whenever the new value is already in-sync with the backend.
  // PatientID we've already fetched folder names for — the display-set
  // subscription below fires repeatedly, and this keeps it to one request.
  // Faculty-dashboard (user) flow: per-ROI question-modal answers, kept here (not saved during
  // drawing) and gathered into the Submit Answer payload. Keyed by measurement uid.
  const facultyFormByUidRef = useRef<Map<string, Record<string, unknown>>>(new Map());
  // Review/preview (student side): per-ROI form_data for BOTH the student's and the faculty/admin
  // annotations, keyed by the OHIF measurement uid. preview-measurements already returns faculty
  // form_data, so the review modal reads it from here instead of the student-only /question-answer
  // endpoint (which only knows CaseStudentAnswer and would render faculty ROIs blank).
  const previewFormByUidRef = useRef<Record<string, any>>({});
  const folderNamesPatientRef = useRef<string | null>(null);
  const initialAcrLoadedRef = useRef(false);
  const lastSavedAcrRef = useRef<string | null>(null);
  const [currentFormData, setCurrentFormData] = useState<any>(null);
  const [currentAnnotationIndex, setCurrentAnnotationIndex] = useState<number>(1);
  // ViewType management
  const [currentViewType, setCurrentViewType] = useState<'diagnostic' | 'screening'>('diagnostic');
  const [showRecallModal, setShowRecallModal] = useState(false);
  // Faculty-dashboard (user) flow, screening cases: the case-level recall decision. Captured from
  // the Recall modal (not saved during drawing) and sent per course from the Submit Answer picker.
  const [facultyRecall, setFacultyRecall] = useState(false);

  // Case navigation state
  const [caseList, setCaseList] = useState([]);
  const [currentCaseIndex, setCurrentCaseIndex] = useState(0);
  const [isLoadingCases, setIsLoadingCases] = useState(false);
  const [caseListError, setCaseListError] = useState(null);
  const [moduleTitle, setModuleTitle] = useState<string>('');

  // Add state for validation modal
  const [showValidationModal, setShowValidationModal] = useState(false);
  const [validationMessage, setValidationMessage] = useState('');
  const [showInstructionsModal, setShowInstructionsModal] = useState(false);
  const [showCaseHistoryModal, setShowCaseHistoryModal] = useState(false);
  const [showOverlayFieldsModal, setShowOverlayFieldsModal] = useState(false);
  const [caseHistoryText, setCaseHistoryText] = useState('');
  // Case Notes (all cases — screening + diagnostic): a per-case rich-text note. Admin + master faculty edit the master note;
  // a non-master faculty edits their case-set note; students view it read-only.
  const [showCaseNotesModal, setShowCaseNotesModal] = useState(false);
  const [caseNotesText, setCaseNotesText] = useState('');
  // Case Report (all modalities + view types): one rich-text (HTML) report per case. Admin/master
  // faculty edit; case-set faculty + students read-only. Held as HTML, loaded by fetchReport().
  const [showReportModal, setShowReportModal] = useState(false);
  const [reportHtml, setReportHtml] = useState('');
  // Whether the CURRENT viewer may edit the report — authoritative from the report GET (admin → true,
  // master/case-owner faculty → true, case-set faculty + students → false). Avoids depending on the
  // answer-flow's lazily-set isMasterFaculty, which is false until "Add Answer" is clicked.
  const [reportCanEdit, setReportCanEdit] = useState(false);
  const [annotationData, setAnnotationData] = useState<any>(null);

  // Lexa AI reporting panel — single panel, two modes ('generate' | 'correct').
  const [lexaPanelMode, setLexaPanelMode] = useState<'generate' | 'correct' | null>(null);
  // ROI form data (one entry per annotation) for the current student/case —
  // captured from the same /annotation-measurements GET we already make on
  // mount, so the Lexa panel can compose Key Findings from real ROI answers.
  const [roiFormDataList, setRoiFormDataList] = useState<Array<Record<string, unknown> | null>>([]);
  // Patient demographics from DICOM metadata for Lexa "patient" payload.
  const [patientInfo, setPatientInfo] = useState<{ age: string; sex: string }>({
    age: '',
    sex: '',
  });

  const {
    courseId,
    moduleId,
    caseId,
    studentId,
    viewType,
    userType,
    facultyId,
    StudyInstanceUIDs,
    isPreview,
    isFellowship,
    programId,
    phaseId,
    answerAuth,
    caseSetId,
  } = useCustomParams();
  // Fellowship cases come to OHIF with `programId` instead of `courseId`.
  // Existing backend endpoints expect a value in the `:courseId` URL slot;
  // when fellowship, the backend routes by the `is_fellowship` query flag
  // so this positional value is a pass-through but must NOT be `undefined`
  // (which would render literally in the URL path).
  const urlCourseId = isFellowship ? programId : courseId;
  const isAddAnswerClicked = useUIStateStore(state => !!state.uiState.addAnswerClicked);
  const { setUIState } = useUIStateStore();
  // Faculty-dashboard (user) answer flow: the logged-in faculty submits via the
  // /user/faculty answer endpoints + a course picker, instead of the admin per-change saves.
  const isUserFacultyAnswer = userType === 'faculty' && answerAuth === 'user';
  // Scope for the faculty prefill reads. Faculty answers are CASE-SET scoped now: opened from a set
  // → that set's answer with master fallback; opened from "My cases" → master/default answer.
  const facultyScopeQuery =
    isUserFacultyAnswer && caseSetId ? `?case_set_id=${encodeURIComponent(caseSetId)}` : '';
  const [coursePickerOpen, setCoursePickerOpen] = useState(false);
  const [answerTargets, setAnswerTargets] = useState<
    Array<{ case_set_id: number; case_set_name: string; course_count: number; answered: boolean }>
  >([]);
  const [selectedSetIds, setSelectedSetIds] = useState<number[]>([]);
  // Only the case OWNER faculty (assigned to the case itself) may set the master/default answer.
  const [isMasterFaculty, setIsMasterFaculty] = useState(false);
  const [submittingFacultyAnswer, setSubmittingFacultyAnswer] = useState(false);
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { show } = useModal();

  // Get viewType from URL or localStorage
  useEffect(() => {
    if (viewType) {
      setCurrentViewType(viewType);
      localStorage.setItem('ohif-viewType', viewType);
    } else {
      const storedViewType = localStorage.getItem('ohif-viewType') as 'diagnostic' | 'screening';
      if (storedViewType) {
        setCurrentViewType(storedViewType);
      }
    }
  }, []);

  const [
    leftPanelProps,
    rightPanelProps,
    resizablePanelGroupProps,
    resizableLeftPanelProps,
    resizableViewportGridPanelProps,
    resizableRightPanelProps,
    onHandleDragging,
  ] = useResizablePanels(
    leftPanelClosedState,
    setLeftPanelClosed,
    rightPanelClosedState,
    setRightPanelClosed,
    hasLeftPanels,
    hasRightPanels
  );

  // Extract onOpen and onClose from leftPanelProps
  const { onOpen: onLeftPanelOpen, onClose: onLeftPanelClose } = leftPanelProps as {
    onOpen: () => void;
    onClose: () => void;
  };

  const handleMouseEnter = () => {
    (document.activeElement as HTMLElement)?.blur();
  };

  const LoadingIndicatorProgress = customizationService.getCustomization(
    'ui.loadingIndicatorProgress'
  );

  /**
   * Set body classes (tailwindcss) that don't allow vertical
   * or horizontal overflow (no scrolling). Also guarantee window
   * is sized to our viewport.
   */
  useEffect(() => {
    document.body.classList.add('bg-black');
    document.body.classList.add('overflow-hidden');

    return () => {
      document.body.classList.remove('bg-black');
      document.body.classList.remove('overflow-hidden');
    };
  }, []);

  // Notify other components (e.g. HangingProtocolDropdown) when sidebar toggles
  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent('ohif-sidebar-toggle', {
        detail: { isOpen: !leftPanelClosedState },
      })
    );
  }, [leftPanelClosedState]);

  const getComponent = id => {
    const entry = extensionManager.getModuleEntry(id);

    if (!entry || !entry.component) {
      throw new Error(
        `${id} is not valid for an extension module or no component found from extension ${id}. Please verify your configuration or ensure that the extension is properly registered. It's also possible that your mode is utilizing a module from an extension that hasn't been included in its dependencies (add the extension to the "extensionDependencies" array in your mode's index.js file). Check the reference string to the extension in your Mode configuration`
      );
    }

    return { entry };
  };

  // Hanging-protocol loader gate.
  //
  // Problem (the "flicker"): OHIF applies a DEFAULT hanging protocol the moment
  // display sets land, then HangingProtocolDropdown swaps in the BIEDX breast
  // protocol (hpMammo / hpCEM / hpMR) a beat later. If the loader hides after
  // the DEFAULT layout paints, the user sees the wrong-ordered grid and then a
  // visible jump when the real protocol applies — and the same jump on every
  // manual stage change. To keep it smooth we hold a full-screen loader OVER
  // the viewport until the protocol the user / auto-apply actually asked for
  // has settled and painted.
  //
  // Coordination: HangingProtocolDropdown dispatches a `viewer-hp-transition`
  // window event immediately before it runs ANY setHangingProtocol command
  // (initial auto-apply AND manual stage changes). That event tells this gate
  // "a deliberate swap is starting — keep the loader up until its panes paint."
  // When NO transition is requested shortly after a protocol change (a plain
  // non-breast study, e.g. US, that only ever gets the default protocol), a
  // grace timer lets the loader finish on the current protocol so it never
  // hangs.
  //
  // Each transition waits for every pane's first IMAGE_RENDERED with non-zero
  // dimensions (so partially-empty grids — "WW/WL: -- / --", "1/0", blank panes
  // — are never shown). For multi-frame stacks (DBT, MRI) only the FIRST frame
  // is gated; background frame prefetch keeps running. A 30s hard ceiling
  // guarantees the loader can never trap the user.
  //
  // This supersedes the previous modalitySlug-based gate (which waited for a
  // specific targetProtocolId but was one-shot, so it never covered manual
  // stage changes). REVERT NOTE: to restore the old behaviour, bring back the
  // modalitySlug/targetProtocolId gate that finished on the matching
  // PROTOCOL_CHANGED, and drop the `viewer-hp-transition` dispatch in
  // HangingProtocolDropdown.tsx (`runHangingProtocol`).
  useEffect(() => {
    const HARD_TIMEOUT_MS = 30000;
    // Must stay LARGER than the auto-apply delay in HangingProtocolDropdown
    // (currently 250ms) so the breast protocol's transition always arrives
    // before the default protocol's grace window elapses.
    const GRACE_MS = 900;
    // [MR-AUTO-ORIENT] For MR, the auto-orient flip (A-top / R-left) settles
    // ASYNCHRONOUSLY after the panes paint, so releasing the loader the instant
    // they render lets the reader see the pane flip into place. Hold the MR loader
    // this much longer (covers the 0/150/400/700ms orient re-applies) so the
    // standard orientation is already in place when the loader lifts.
    const MR_ORIENT_SETTLE_MS = 900;

    let renderedElements = new Set<HTMLElement>();
    let attachedListeners: Array<{ el: HTMLElement; fn: EventListener }> = [];
    let viewportDataUnsub: (() => void) | null = null;
    let hardTimer: ReturnType<typeof setTimeout> | null = null;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    let watchStarted = false;
    let settled = false;
    let transitionRequested = false;
    // HOLD mode: a multi-step transition (e.g. the MG two-hop reset) dispatches
    // an intermediate `viewer-hp-transition` with `{ hold: true }`. While held,
    // the loader stays up and does NOT settle on the intermediate stage's paint
    // — it waits for the FINAL (non-hold) transition. Without this the fast-
    // painting intermediate stage flashes between the two hops.
    let holdMode = false;

    const clearWatchResources = () => {
      attachedListeners.forEach(({ el, fn }) =>
        el.removeEventListener(CoreEnums.Events.IMAGE_RENDERED, fn)
      );
      attachedListeners = [];
      if (viewportDataUnsub) {
        viewportDataUnsub();
        viewportDataUnsub = null;
      }
      if (hardTimer) {
        clearTimeout(hardTimer);
        hardTimer = null;
      }
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      clearWatchResources();
      // MR: keep the loader up through the auto-orient settle window so the reader
      // never sees the pane flip into the standard orientation. Non-MR settles at
      // paint time — release immediately.
      const isMR = hangingProtocolService.protocol?.id === '@ohif/hpMR';
      if (isMR) {
        setTimeout(() => setShowLoadingIndicator(false), MR_ORIENT_SETTLE_MS);
      } else {
        setShowLoadingIndicator(false);
      }
    };

    const hasValidDims = (vp: any): boolean => {
      const dims = vp?.getImageData?.()?.dimensions;
      return Array.isArray(dims) && dims[0] > 0 && dims[1] > 0;
    };

    const beginViewportWatch = () => {
      if (watchStarted) return;
      watchStarted = true;
      // [LOADER-PANE-COUNT] Wait only on panes that ACTUALLY matched a display
      // set, not on every pane the stage declares.
      //
      // A declared-but-unmatched pane (e.g. an MR study with no MIP RL / MIP SI,
      // or a stage whose series is absent) never gets image data, so it never
      // fires IMAGE_RENDERED with non-zero dimensions and can never join
      // renderedElements. Counting declared panes therefore made tryFinish()
      // unsatisfiable on any incomplete study, and the loader sat there until the
      // HARD_TIMEOUT_MS ceiling (+ MR_ORIENT_SETTLE_MS for MR) ~= 31s, even though
      // the matched panes had already painted underneath it.
      //
      // Source = hangingProtocolService.getMatchDetails(), NOT the viewport grid.
      // _updateViewports() rebuilds viewportMatchDetails BEFORE PROTOCOL_CHANGED
      // is broadcast (HangingProtocolService), so it already describes the NEW
      // stage when this runs. The grid, by contrast, is filled by a separate
      // PROTOCOL_CHANGED subscriber through the React useReducer, which has not
      // flushed yet in this same tick — reading it here would return the PREVIOUS
      // stage's panes and could release the loader early.
      //
      // The matched test mirrors the service's own _matchAllViewports: an
      // unmatched entry keeps its displaySetsInfo but WITHOUT a
      // displaySetInstanceUID, and is still present in the map, so matched can
      // never exceed declaredPanes.
      const declaredPanes =
        hangingProtocolService.protocol?.stages?.[hangingProtocolService.stageIndex]?.viewports
          ?.length ?? 1;

      let matchedPanes = 0;
      try {
        const matchDetails = hangingProtocolService.getMatchDetails?.()?.viewportMatchDetails;
        if (matchDetails) {
          matchedPanes = Array.from(matchDetails.values()).filter(
            (vp: any) => vp?.displaySetsInfo?.[0]?.displaySetInstanceUID
          ).length;
        }
      } catch {
        /* non-fatal — fall back to the declared count below */
      }

      // Fall back to the declared count when match details are unavailable or
      // report nothing matched: that keeps the pre-existing behaviour (wait, then
      // release on the hard ceiling) rather than acting on a state we can't
      // interpret. Clamped to [1, declaredPanes] so a bad count can never release
      // the loader early.
      const numPanes = Math.min(Math.max(matchedPanes || declaredPanes, 1), declaredPanes);

      const tryFinish = () => {
        if (renderedElements.size >= numPanes) finish();
      };

      const watchViewport = (viewportId: string | undefined) => {
        if (!viewportId || !cornerstoneViewportService) return;
        const vp = cornerstoneViewportService.getCornerstoneViewport(viewportId);
        const el = (vp as any)?.element as HTMLElement | undefined;
        if (!el || renderedElements.has(el)) return;

        if (hasValidDims(vp)) {
          renderedElements.add(el);
          tryFinish();
          return;
        }
        const onRendered = () => {
          if (!hasValidDims(vp)) return;
          el.removeEventListener(CoreEnums.Events.IMAGE_RENDERED, onRendered);
          renderedElements.add(el);
          tryFinish();
        };
        el.addEventListener(CoreEnums.Events.IMAGE_RENDERED, onRendered);
        attachedListeners.push({ el, fn: onRendered });
      };

      if (cornerstoneViewportService?.subscribe && cornerstoneViewportService.EVENTS) {
        const sub = cornerstoneViewportService.subscribe(
          cornerstoneViewportService.EVENTS.VIEWPORT_DATA_CHANGED,
          (evt: any) => watchViewport(evt?.viewportId)
        );
        viewportDataUnsub = sub?.unsubscribe ?? null;
      }

      // Catch viewports that already had their data set before this subscriber
      // ran (e.g. fast cache hits during a stage swap).
      try {
        const re = cornerstoneViewportService?.getRenderingEngine?.();
        const viewports = re?.getViewports?.();
        if (viewports) {
          Object.values(viewports).forEach((vp: any) => watchViewport(vp?.id));
        }
      } catch {
        /* non-fatal */
      }

      if (hardTimer) clearTimeout(hardTimer);
      hardTimer = setTimeout(finish, HARD_TIMEOUT_MS);
    };

    // Re-arm for a brand-new transition: drop any in-flight watch, reset the
    // pane tally, bring the loader back over the viewport, and re-arm the hard
    // ceiling so a transition that never lands a PROTOCOL_CHANGED can't hang.
    const armForNewTransition = () => {
      clearWatchResources();
      renderedElements = new Set();
      watchStarted = false;
      settled = false;
      setShowLoadingIndicator(true);
      hardTimer = setTimeout(finish, HARD_TIMEOUT_MS);
    };

    const onTransitionRequested = (evt?: Event) => {
      transitionRequested = true;
      holdMode = !!(evt as CustomEvent)?.detail?.hold;
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      armForNewTransition();
    };

    const onProtocolChanged = () => {
      if (transitionRequested) {
        if (holdMode) {
          // Intermediate hop of a multi-step transition — keep the loader up and
          // do NOT watch/settle on this stage. Stay armed (transitionRequested
          // remains true) until the final, non-hold transition arrives.
          return;
        }
        // The deliberate swap we were told to wait for just applied — watch its
        // panes and hide the loader once they paint.
        transitionRequested = false;
        watchStarted = false;
        beginViewportWatch();
        return;
      }
      // Unsolicited change (default protocol at init, or an external caller).
      // Give the dropdown a short window to request a transition; if none comes,
      // treat this protocol as final so the loader never hangs.
      if (!graceTimer && !settled) {
        graceTimer = setTimeout(() => {
          graceTimer = null;
          if (!transitionRequested && !settled) {
            beginViewportWatch();
          }
        }, GRACE_MS);
      }
    };

    window.addEventListener('viewer-hp-transition', onTransitionRequested);
    const { unsubscribe } = hangingProtocolService.subscribe(
      HangingProtocolService.EVENTS.PROTOCOL_CHANGED,
      onProtocolChanged
    );

    return () => {
      window.removeEventListener('viewer-hp-transition', onTransitionRequested);
      unsubscribe();
      if (graceTimer) clearTimeout(graceTimer);
      clearWatchResources();
    };
  }, [hangingProtocolService, cornerstoneViewportService]);

  const getViewportComponentData = viewportComponent => {
    const { entry } = getComponent(viewportComponent.namespace);

    return {
      component: entry.component,
      isReferenceViewable: entry.isReferenceViewable,
      displaySetsToDisplay: viewportComponent.displaySetsToDisplay,
    };
  };

  // Capture PatientAge / PatientSex from the first display-set as soon as
  // it loads. Used by the Lexa panel to pre-fill the patient block.
  // PatientAge comes through DICOM as e.g. "045Y"; we strip non-digits so
  // the number lands cleanly in the Age input.
  useEffect(() => {
    const computePatientInfo = () => {
      const displaySets = displaySetService?.getActiveDisplaySets?.();
      if (!displaySets || displaySets.length === 0) {
        return;
      }
      const instance = displaySets[0]?.instances?.[0] || (displaySets[0] as any)?.instance;
      if (!instance) {
        return;
      }
      const rawAge = instance.PatientAge as string | undefined;
      const ageDigits = rawAge ? String(rawAge).replace(/[^0-9]/g, '') : '';
      let sex = '';
      if (instance.PatientSex === 'M') {
        sex = 'Male';
      } else if (instance.PatientSex === 'F') {
        sex = 'Female';
      } else if (instance.PatientSex === 'O') {
        sex = 'Other';
      } else {
        sex = instance.PatientSex || '';
      }
      setPatientInfo({ age: ageDigits, sex });

      // Folder names for EVERY study of this patient. The module case list only
      // covers the current module, so a same-patient study opened from another
      // module (or the compare dropdown) had no label. `folder_name` lives only
      // in our `cases` table — it is not a DICOM tag — so it must come from the
      // LMS, keyed by PatientID. Merged into the same store key the module list
      // writes, so the sidebar rows, the compare dropdown and the viewport
      // overlay all read one map. Fetched once per PatientID.
      const patientId = instance.PatientID as string | undefined;
      if (patientId && patientId !== folderNamesPatientRef.current) {
        folderNamesPatientRef.current = patientId;
        const endpoint =
          userType === 'faculty'
            ? isUserFacultyAnswer
              ? '/user/faculty/cases/folder-names'
              : '/admin/cases/folder-names'
            : '/user/cases/folder-names';
        apiCall(() => apiService.get(`${endpoint}?patient_id=${encodeURIComponent(patientId)}`))
          .then((result: any) => {
            const map = (result?.success ? result?.data?.data : null) as Record<string, string> | null;
            if (!map || typeof map !== 'object') {
              return;
            }
            setUIState('studyFolderNames', {
              ...((useUIStateStore.getState().uiState.studyFolderNames as Record<string, string>) || {}),
              ...map,
            });
          })
          .catch(() => {
            /* Non-fatal — labels just fall back to their previous value. */
          });
      }
    };

    // Run once in case display sets are already loaded by the time we mount.
    computePatientInfo();

    const subscription = displaySetService?.subscribe?.(
      displaySetService.EVENTS.DISPLAY_SETS_ADDED,
      computePatientInfo
    );
    return () => subscription?.unsubscribe?.();
  }, [displaySetService, userType, setUIState]);

  useEffect(() => {
    const { unsubscribe } = panelService.subscribe(
      panelService.EVENTS.PANELS_CHANGED,
      ({ options }) => {
        setHasLeftPanels(hasPanels('left'));
        setHasRightPanels(hasPanels('right'));
        if (options?.leftPanelClosed !== undefined) {
          setLeftPanelClosed(options.leftPanelClosed);
        }
        if (options?.rightPanelClosed !== undefined) {
          setRightPanelClosed(options.rightPanelClosed);
        }
      }
    );

    return () => {
      unsubscribe();
    };
  }, [panelService, hasPanels]);

  useEffect(() => {
    const { measurementService } = servicesManager.services;
    const { unsubscribe } = measurementService.subscribe(
      measurementService.EVENTS.SHOW_MEASUREMENT_MODAL,
      async (data: { measurementUid: string }) => {
        setCurrentMeasurementUid(data.measurementUid);

        // Compute 1-based annotation index for the modal title (ROI-1, Lesion-2, etc.)
        try {
          const allMeasurements = measurementService.getMeasurements();
          const idx = allMeasurements.findIndex((m: any) => m.uid === data.measurementUid);
          setCurrentAnnotationIndex(idx >= 0 ? idx + 1 : allMeasurements.length + 1);
        } catch {
          setCurrentAnnotationIndex(1);
        }

        if (userType === 'student') {
          // In review/preview, the student's AND the faculty/admin form_data are already loaded via
          // preview-measurements (keyed by uid). Read from memory so a faculty ROI shows its answers —
          // the student /question-answer endpoint only knows CaseStudentAnswer and returns blank for
          // faculty ROIs. If the uid isn't in memory (or not preview), fall back to the API so the
          // student's own ROIs can never regress.
          const inMemoryForm = isPreview ? previewFormByUidRef.current?.[data.measurementUid] : undefined;
          if (inMemoryForm !== undefined) {
            setCurrentFormData(inMemoryForm ?? null);
            setShowMeasurementModal(true);
          } else {
            const result = await apiCall(() =>
              apiService.get(`/user/cases/question-answer/${data.measurementUid}`)
            );
            if (result.success) {
              const { data: formData } = result.data as any;
              setCurrentFormData(formData || null);
              setShowMeasurementModal(true);
            } else {
              console.error('Failed to fetch measurement data:', (result as any).error);
              // Handle error - could show notification or set error state
            }
          }
        } else {
          if (isAddAnswerClicked) {
            const result = await apiCall(() =>
              apiService.get(
                `${isUserFacultyAnswer ? '/user/faculty/cases' : '/admin/cases'}/question-answer/${data.measurementUid}${facultyScopeQuery}`
              )
            );
            if (result.success) {
              const { data: formData } = result.data as any;
              console.log('formData--------------', formData);
              setCurrentFormData(formData || null);
              console.log('SHOW_MEASUREMENT_MODAL event received in ViewerLayout', data);
              setShowMeasurementModal(true);
            } else {
              console.error('Failed to fetch measurement data:', (result as any).error);
              // Handle error - could show notification or set error state
            }
          }
        }
      }
    );
    return () => unsubscribe();
  }, [servicesManager.services.measurementService, currentViewType, isAddAnswerClicked]);

  useEffect(() => {
    const { measurementService } = servicesManager.services;
    const { unsubscribe } = measurementService.subscribe(
      measurementService.EVENTS.SHOW_RECALL_MODAL,
      (data: {
        measurementUid: string;
        annotationData: any;
        modality: string;
        measurement: any;
      }) => {
        setCurrentMeasurementUid(data.measurementUid);
        setAnnotationData(data.annotationData);
        console.log('SHOW_RECALL_MODAL event received in ViewerLayout', data);
        setShowRecallModal(true);
      }
    );
    return () => unsubscribe();
  }, [servicesManager.services.measurementService, currentViewType]);

  useEffect(() => {
    const getToolMapping = async () => {
      if (isPreview) {
        const result = await apiCall(() =>
          apiService.get(
            `/user/cases/evaluation/preview-measurements/${urlCourseId}/${moduleId}/${caseId}/${studentId}${buildFellowshipQuery({ isFellowship, programId, phaseId, moduleId })}`
          )
        );
        if (result.success) {
          const { data } = result.data as any;
          console.log('data--------------', data);
          if (Array.isArray(data)) {
            setRoiFormDataList(data.map((it: any) => it?.form_data ?? null));
            // Also key each ROI's form_data by the OHIF measurement uid so the review modal can show
            // it (faculty ROIs included). form_data may arrive as a raw JSON string — parse to object.
            const byUid: Record<string, any> = {};
            data.forEach((it: any) => {
              const uid = it?.measurement_data?.uid;
              if (!uid) return;
              let fd = it?.form_data ?? null;
              if (typeof fd === 'string') {
                try {
                  fd = JSON.parse(fd);
                } catch {
                  fd = null;
                }
              }
              byUid[uid] = fd;
            });
            previewFormByUidRef.current = byUid;
          }
          if (data && data.length > 0) {
            data.forEach(item => {
              // Skip rows with no drawn measurement (e.g. a form-only answer row) — they have no
              // measurement_data/toolName and would crash the tool-mapping lookup.
              if (!item?.measurement_data?.toolName) return;
              const CORNERSTONE_3D_TOOLS_SOURCE_NAME = 'Cornerstone3DTools';
              const CORNERSTONE_3D_TOOLS_SOURCE_VERSION = '0.1';

              // Get existing source and mappings
              const existingSource = servicesManager.services.measurementService.getSource(
                CORNERSTONE_3D_TOOLS_SOURCE_NAME,
                CORNERSTONE_3D_TOOLS_SOURCE_VERSION
              );

              console.log('existingSource--------------', existingSource);

              const sourceMappings = servicesManager.services.measurementService.getSourceMappings(
                CORNERSTONE_3D_TOOLS_SOURCE_NAME,
                CORNERSTONE_3D_TOOLS_SOURCE_VERSION
              );
              const toolMapping = sourceMappings.find(
                mapping => mapping.annotationType === item.measurement_data.toolName
              );

              const dataSource = extensionManager.getActiveDataSource()[0];

              console.log('existingSource', existingSource);
              console.log('toolMapping', toolMapping);
              console.log('dataSource', dataSource);
              console.log('item.measurement_data', item.measurement_data);

              // Transform data to match expected structure for addRawMeasurement
              const transformedData = {
                measurement: item.measurement_data,
                annotation: item.annotation_data,
                uid: item.measurement_data.uid,
                id: item.measurement_data.uid,
                toolName: item.measurement_data.toolName,
                formData: item.form_data || null,
              };

              // Use addRawMeasurement with transformed data
              servicesManager.services.measurementService.addRawMeasurement(
                existingSource,
                item.measurement_data.toolName,
                transformedData,
                toolMapping.toMeasurementSchema,
                dataSource
              );
            });
          }
        } else {
          console.error('Failed to fetch tool mapping data:', (result as any).error);
        }
      } else {
        if (userType === 'student') {
          const result = await apiCall(() =>
            apiService.get(
              `/user/cases/annotation-measurements/${urlCourseId}/${moduleId}/${caseId}/${studentId}${buildFellowshipQuery({ isFellowship, programId, phaseId, moduleId })}`
            )
          );
          if (result.success) {
            const { data } = result.data as any;
            console.log('data--------------', data);
            // Capture per-ROI form_data for the Lexa panel's Key Findings.
            // Order here is the order the backend returned (= submission
            // order), which matches OHIF's measurement list, so ROI-1 / ROI-2
            // labels stay consistent with the rest of the UI.
            if (Array.isArray(data)) {
              setRoiFormDataList(data.map((it: any) => it?.form_data ?? null));
            }
            if (data && data.length > 0) {
              data.forEach(item => {
                // Skip rows with no drawn measurement (e.g. a form-only answer row) — they have no
                // measurement_data/toolName and would crash the tool-mapping lookup.
                if (!item?.measurement_data?.toolName) return;
                const CORNERSTONE_3D_TOOLS_SOURCE_NAME = 'Cornerstone3DTools';
                const CORNERSTONE_3D_TOOLS_SOURCE_VERSION = '0.1';

                // Get existing source and mappings
                const existingSource = servicesManager.services.measurementService.getSource(
                  CORNERSTONE_3D_TOOLS_SOURCE_NAME,
                  CORNERSTONE_3D_TOOLS_SOURCE_VERSION
                );

                console.log('existingSource--------------', existingSource);

                const sourceMappings =
                  servicesManager.services.measurementService.getSourceMappings(
                    CORNERSTONE_3D_TOOLS_SOURCE_NAME,
                    CORNERSTONE_3D_TOOLS_SOURCE_VERSION
                  );
                const toolMapping = sourceMappings.find(
                  mapping => mapping.annotationType === item.measurement_data.toolName
                );

                const dataSource = extensionManager.getActiveDataSource()[0];

                console.log('existingSource', existingSource);
                console.log('toolMapping', toolMapping);
                console.log('dataSource', dataSource);
                console.log('item.measurement_data', item.measurement_data);

                // Transform data to match expected structure for addRawMeasurement
                const transformedData = {
                  measurement: item.measurement_data,
                  annotation: item.annotation_data,
                  uid: item.measurement_data.uid,
                  id: item.measurement_data.uid,
                  toolName: item.measurement_data.toolName,
                  formData: item.form_data || null,
                };

                // Use addRawMeasurement with transformed data
                servicesManager.services.measurementService.addRawMeasurement(
                  existingSource,
                  item.measurement_data.toolName,
                  transformedData,
                  toolMapping.toMeasurementSchema,
                  dataSource
                );
              });
            }
          } else {
            console.error('Failed to fetch tool mapping data:', (result as any).error);
          }
        } else {
          if (isAddAnswerClicked) {
            const result = await apiCall(() =>
              apiService.get(
                `${isUserFacultyAnswer ? '/user/faculty/cases' : '/admin/cases'}/annotation-measurements/${caseId}/${facultyId}${facultyScopeQuery}`
              )
            );
            if (result.success) {
              const { data } = result.data as any;
              console.log('data--------------', data);
              if (Array.isArray(data)) {
                setRoiFormDataList(data.map((it: any) => it?.form_data ?? null));
              }
              if (data && data.length > 0) {
                data.forEach(item => {
                  // Skip rows with no drawn measurement (e.g. a form-only answer row) — they have no
                  // measurement_data/toolName and would crash the tool-mapping lookup.
                  if (!item?.measurement_data?.toolName) return;
                  const CORNERSTONE_3D_TOOLS_SOURCE_NAME = 'Cornerstone3DTools';
                  const CORNERSTONE_3D_TOOLS_SOURCE_VERSION = '0.1';

                  // Get existing source and mappings
                  const existingSource = servicesManager.services.measurementService.getSource(
                    CORNERSTONE_3D_TOOLS_SOURCE_NAME,
                    CORNERSTONE_3D_TOOLS_SOURCE_VERSION
                  );

                  console.log('existingSource--------------', existingSource);

                  const sourceMappings =
                    servicesManager.services.measurementService.getSourceMappings(
                      CORNERSTONE_3D_TOOLS_SOURCE_NAME,
                      CORNERSTONE_3D_TOOLS_SOURCE_VERSION
                    );
                  const toolMapping = sourceMappings.find(
                    mapping => mapping.annotationType === item.measurement_data.toolName
                  );

                  const dataSource = extensionManager.getActiveDataSource()[0];

                  console.log('existingSource', existingSource);
                  console.log('toolMapping', toolMapping);
                  console.log('dataSource', dataSource);
                  console.log('item.measurement_data', item.measurement_data);

                  // Transform data to match expected structure for addRawMeasurement
                  const transformedData = {
                    measurement: item.measurement_data,
                    annotation: item.annotation_data,
                    uid: item.measurement_data.uid,
                    id: item.measurement_data.uid,
                    toolName: item.measurement_data.toolName,
                    formData: item.form_data || null,
                  };

                  // Seed the faculty ROI-form map from the loaded answer so a later faculty
                  // submit re-sends forms the faculty didn't re-edit this session. Without this,
                  // gatherFacultyAnnotations() sends form_data: null for untouched annotations and
                  // the batch submit WIPES their previously-saved ROI answers.
                  if (item.form_data) {
                    try {
                      facultyFormByUidRef.current.set(
                        item.measurement_data.uid,
                        typeof item.form_data === 'string' ? JSON.parse(item.form_data) : item.form_data
                      );
                    } catch {
                      /* ignore malformed form_data */
                    }
                  }

                  // Use addRawMeasurement with transformed data
                  servicesManager.services.measurementService.addRawMeasurement(
                    existingSource,
                    item.measurement_data.toolName,
                    transformedData,
                    toolMapping.toMeasurementSchema,
                    dataSource
                  );
                });
              }
            } else {
              console.error('Failed to fetch tool mapping data:', (result as any).error);
            }
          }
        }
      }
    };

    // Wrapper for the initial-fetch path: primes the auto-save refs so
    // the loaded value isn't echoed back as a save. Use this anywhere we
    // set studentAcrValues from the backend's response.
    const seedStudentAcr = (values: typeof studentAcrValues) => {
      lastSavedAcrRef.current = JSON.stringify(values);
      initialAcrLoadedRef.current = true;
      setStudentAcrValues(values);
    };

    const getAcrValues = async () => {
      if (userType === 'student' || isPreview) {
        const result = await apiCall(() =>
          apiService.get(
            `/user/cases/acr-values/${urlCourseId}/${moduleId}/${caseId}/${studentId}${buildFellowshipQuery({ isFellowship, programId, phaseId, moduleId })}`
          )
        );
        if (
          result.success &&
          (result.status === HTTP_STATUS.OK || result.status === HTTP_STATUS.CREATED)
        ) {
          const { data } = result.data as any;
          if (data) {
            if (isPreview) {
              setFacultyAcrValues(data.faculty_result_data || acrConfig.defaultValues);
            }
            seedStudentAcr(data.result_data || acrConfig.defaultValues);
          }
        } else {
          setFacultyAcrValues(acrConfig.defaultValues);
          seedStudentAcr(acrConfig.defaultValues);
        }
      }
      if (userType === 'faculty' || isPreview) {
        if (isAddAnswerClicked) {
          const result = await apiCall(() =>
            apiService.get(
              `${isUserFacultyAnswer ? '/user/faculty/cases' : '/admin/cases'}/acr-values/${caseId}${facultyScopeQuery}`
            )
          );
          if (
            result.success &&
            (result.status === HTTP_STATUS.OK || result.status === HTTP_STATUS.CREATED)
          ) {
            const { data } = result.data as any;
            if (data) {
              if (isPreview) {
                setFacultyAcrValues(data.result_data || acrConfig.defaultValues);
              } else {
                seedStudentAcr(data.result_data || acrConfig.defaultValues);
                // Screening: seed the recall decision so editing an existing answer reflects it.
                if (isUserFacultyAnswer) {
                  setFacultyRecall(!!data.is_recall);
                }
              }
            }
          } else {
            if (isPreview) {
              setFacultyAcrValues(acrConfig.defaultValues);
            } else {
              seedStudentAcr(acrConfig.defaultValues);
            }
          }
        }
      }
    };

    // Load saved annotations + ACR only once the viewport has actually
    // RENDERED an image — not after a guessed fixed delay.
    //
    // The previous `setTimeout(1000)` was a race: on fast machines (local) 1s
    // was enough for the first frame to render, so annotations applied and drew.
    // On UAT (remote server, larger studies, and slower first-frame decode since
    // the JPEG2000-lossless transcoding rollout) the first render often lands
    // AFTER 1s, so annotations were added before the image/displaySet was ready
    // and never drew — even though the fetch API still ran (data applied too
    // early). Gating on real readiness makes it deterministic regardless of
    // network/decode speed. A generous fallback ceiling still attempts once even
    // if no image ever renders (broken case), matching the old "always attempts"
    // behaviour.
    let cancelled = false;
    const startedAt = Date.now();
    const READY_POLL_MS = 200;
    const READY_MAX_WAIT_MS = 15000;

    // True once any viewport has a real (non-zero) image on screen. Same check
    // the HP-loader gate above uses (`getImageData().dimensions`).
    const isAnyViewportRendered = (): boolean => {
      try {
        const re = cornerstoneViewportService?.getRenderingEngine?.();
        const viewports = re?.getViewports?.();
        if (!viewports) {
          return false;
        }
        return Object.values(viewports).some((vp: any) => {
          const dims = vp?.getImageData?.()?.dimensions;
          return Array.isArray(dims) && dims[0] > 0 && dims[1] > 0;
        });
      } catch {
        return false;
      }
    };

    const runLoad = async () => {
      if (cancelled) {
        return;
      }
      await getToolMapping();
      if (cancelled) {
        return;
      }
      await getAcrValues();
      if (cancelled) {
        return;
      }
      // Cornerstone's low-level `annotationManager.addAnnotation` does NOT
      // trigger a render (see initMeasurementService.ts), so force one render
      // now to paint the just-loaded annotations immediately instead of waiting
      // for an incidental camera/render event.
      try {
        const re = cornerstoneViewportService?.getRenderingEngine?.();
        re?.render?.();
      } catch {
        /* non-fatal */
      }
    };

    const waitForViewportThenLoad = () => {
      if (cancelled) {
        return;
      }
      if (isAnyViewportRendered() || Date.now() - startedAt >= READY_MAX_WAIT_MS) {
        runLoad();
      } else {
        setTimeout(waitForViewportThenLoad, READY_POLL_MS);
      }
    };
    waitForViewportThenLoad();

    return () => {
      cancelled = true;
    };
  }, [isAddAnswerClicked, annotationsReloadKey]);

  // Expose a window-attached trigger that the toolbar Reset command
  // calls after `measurementService.clearMeasurements()`. Bumping
  // `annotationsReloadKey` re-runs the fetch effect above, which
  // already correctly gates by userType/isPreview/isAddAnswerClicked:
  //   - student         → re-fetches /user/cases/annotation-measurements
  //   - faculty + addAnswer → re-fetches /admin/cases/annotation-measurements
  //   - faculty no addAnswer → fetch path is a no-op (annotations
  //     were unsaved, so they stay cleared — the desired behaviour)
  //   - preview         → re-fetches preview-measurements (both sides)
  // The window key is scoped to the viewer mount/unmount so it can't
  // leak across navigations.
  useEffect(() => {
    (window as any).__reloadSavedAnnotations = () => setAnnotationsReloadKey(k => k + 1);
    return () => {
      delete (window as any).__reloadSavedAnnotations;
    };
  }, []);

  /**
   * Persist `studentAcrValues` to the backend. Mirrors the body shape that
   * `ACRDisplay`'s manual Save uses, but driven from here so ROI-form-saves
   * (which mutate ACR via `onBreastDensityChange` / `onBiRadsChange` above)
   * are kept in sync with MySQL. Diagnostic-only — screening mode doesn't
   * own ACR state.
   */
  const saveStudentAcrToBackend = useCallback(
    async (values: typeof studentAcrValues) => {
      if (currentViewType !== 'diagnostic') {
        return;
      }
      if (userType === 'faculty' && !isAddAnswerClicked) {
        return;
      }
      // Faculty-dashboard flow: don't per-change save to admin — the ACR (studentAcrValues)
      // is sent once, per selected course, from the Submit Answer course picker.
      if (isUserFacultyAnswer) {
        return;
      }
      try {
        const body: Record<string, unknown> = {
          ...(isFellowship
            ? buildFellowshipBody({ isFellowship, programId, phaseId, moduleId })
            : { course_id: courseId, module_id: moduleId }),
          case_id: caseId,
          student_id: userType === 'student' ? studentId : '',
          result_data: values,
          view_type: viewType,
          user_type: userType,
          faculty_id: userType === 'student' ? '' : facultyId,
          study_instance_uid: StudyInstanceUIDs,
        };
        const endpoint =
          userType === 'student' ? '/user/cases/case-answer' : '/admin/cases/case-answer';
        await apiCall(() => apiService.post(endpoint, body));
      } catch (e) {
        console.error('Auto-save ACR failed:', e);
      }
    },
    [
      currentViewType,
      userType,
      isAddAnswerClicked,
      isFellowship,
      programId,
      phaseId,
      moduleId,
      courseId,
      caseId,
      studentId,
      facultyId,
      viewType,
      StudyInstanceUIDs,
    ]
  );

  /**
   * Auto-save `studentAcrValues` whenever it changes. Skipped until the
   * first backend fetch resolves (`initialAcrLoadedRef`) so we don't echo
   * the initial fetch right back, and skipped when the serialized value
   * matches the last one we wrote (`lastSavedAcrRef`) so the ACR modal's
   * manual Save — which updates the ref pre-emptively — doesn't trigger a
   * second round-trip for the same values.
   */
  useEffect(() => {
    if (!initialAcrLoadedRef.current) {
      return;
    }
    const serialized = JSON.stringify(studentAcrValues);
    if (serialized === lastSavedAcrRef.current) {
      return;
    }
    lastSavedAcrRef.current = serialized;
    saveStudentAcrToBackend(studentAcrValues);
  }, [studentAcrValues, saveStudentAcrToBackend]);

  // Fetch case list for navigation
  const fetchCaseList = async () => {
    // Fellowship cases arrive without a `courseId` (they carry `programId`
    // instead), so gating on `courseId` alone would skip the fetch and
    // suppress the case-navigation panel. `moduleId` is all we need —
    // /user/cases/cases/:moduleId serves both course types (backend branches
    // on the `is_fellowship` query flag).
    if (!moduleId || (!courseId && !isFellowship)) {
      return;
    }

    setIsLoadingCases(true);
    setCaseListError(null);

    try {
      const result = await apiCall(() =>
        apiService.get(
          `/user/cases/cases/${moduleId}${buildFellowshipQuery({ isFellowship, programId, phaseId, moduleId })}`
        )
      );
      console.log('result--------------', result);
      if (result.success) {
        const cases = result.data.data.cases || [];
        const moduleTitle = result.data.data.module_title || '';
        setCaseList(cases);
        setModuleTitle(moduleTitle);
        console.log('cases--------------', cases);

        // Find current case index
        const currentIndex = cases.findIndex(c => c.case_id === +caseId);
        const resolvedIndex = currentIndex >= 0 ? currentIndex : 0;
        setCurrentCaseIndex(resolvedIndex);

        // Store the case label on window for viewport overlay access. Students see
        // the course-wide case number (case_no, e.g. "Case 1"), NOT the folder
        // name (folder name is admin-only). Fall back to case_title only if the
        // sequence hasn't been generated yet.
        const studentCaseTitle =
          cases[resolvedIndex]?.case_no || cases[resolvedIndex]?.case_title || '';
        (window as any).__currentCaseTitle = studentCaseTitle;
        // Also push to the UI state store so the StudyBrowser sidebar can
        // display the case title in place of StudyDescription (reactive read).
        setUIState('caseTitle', studentCaseTitle);

        // StudyInstanceUID -> folder name, built from the case list we just
        // fetched (it already carries `study_instance_uid` + `folder_name`), so
        // the StudyBrowser's "Compare Studies" dropdown can label each study by
        // the folder it was uploaded from instead of a date/modality pair. No
        // extra request. Studies outside this module simply aren't in the map
        // and the dropdown falls back to date · modality.
        setUIState(
          'studyFolderNames',
          cases.reduce((acc, c) => {
            if (c?.study_instance_uid && c?.folder_name) {
              acc[c.study_instance_uid] = c.folder_name;
            }
            return acc;
          }, {} as Record<string, string>)
        );

        // Viewport overlay label for STUDENTS: "Case 1 - Case 13 FU", i.e. the
        // course-wide case number (what a student sees everywhere else in the
        // LMS) followed by the case's folder name. Faculty/admin deliberately
        // keep the plain folder name — they work in folder terms — so this map
        // is built for students only and the overlay falls back to
        // `studyFolderNames` when a study isn't in it. Either part may be
        // missing (e.g. no folder name on a ZIP upload); we join whatever
        // exists rather than rendering a dangling separator.
        if (userType !== 'faculty') {
          setUIState(
            'studyOverlayLabels',
            cases.reduce((acc, c) => {
              if (!c?.study_instance_uid) {
                return acc;
              }
              const label = [c.case_no, c.folder_name].filter(Boolean).join(' - ');
              if (label) {
                acc[c.study_instance_uid] = label;
              }
              return acc;
            }, {} as Record<string, string>)
          );
        }

        // Store current case's subspeciality and modality slugs in global state
        const currentCase = cases[resolvedIndex];
        if (currentCase) {
          setUIState('subSpecialitySlug', currentCase.sub_speciality_slug || null);
          setUIState('modalitySlug', currentCase.modality_slug || null);
          setCaseHistoryText(currentCase.case_history || '');
          // Admin-configured per (subspeciality, modality) overlay fields,
          // resolved server-side in /user/cases/cases/:moduleId. Stamp the
          // result into the overlay store so the viewport shows the admin's
          // picks (or BIEDX defaults if no row exists for this pair).
          // Students see this and cannot change it (menu entry is gated
          // by userType below); admin/faculty can still adjust via the
          // Customize Viewport Overlay modal, which writes back to the
          // same backend row on modal close.
          const overlayFields = Array.isArray(currentCase.viewer_overlay_fields)
            ? currentCase.viewer_overlay_fields
            : ['patient_age', 'case_id', 'view'];
          useOverlayFieldsStore.getState().setSelectedFields(overlayFields);
        }

        console.log('Case list loaded:', cases);
        console.log('Current case index:', resolvedIndex);
      } else {
        setCaseListError('Failed to load case list');
      }
    } catch (error) {
      console.error('Error fetching case list:', error);
      setCaseListError('Error loading case list');
    } finally {
      setIsLoadingCases(false);
    }
  };

  // Navigate to specific case
  const navigateToCase = (targetCaseIndex: number) => {
    if (targetCaseIndex < 0 || targetCaseIndex >= caseList.length) {
      return;
    }

    const targetCase = caseList[targetCaseIndex];
    if (!targetCase) {
      return;
    }

    // Per-case fields move via plain URL params; auth + course/module/student
    // context stays in the cached token payload (re-redeemed on the reload
    // because PrivateRoute sees ?t= in the URL).
    const currentUrl = new URL(window.location.href);
    const encryptedUid = encrypt(targetCase.study_instance_uid || '');
    currentUrl.searchParams.set('StudyInstanceUIDs', encryptedUid);
    currentUrl.searchParams.set('caseId', String(targetCase.case_id));
    currentUrl.searchParams.set(
      'viewType',
      targetCase.view_type === '1' ? 'diagnostic' : 'screening'
    );
    currentUrl.searchParams.delete('data');

    // Full reload re-initialises OHIF state for the next case.
    window.location.replace(currentUrl.toString());
  };

  // Navigation handlers
  const handleNextCase = () => {
    const nextIndex = currentCaseIndex + 1;
    if (nextIndex < caseList.length) {
      navigateToCase(nextIndex);
    }
  };

  const handlePreviousCase = () => {
    const prevIndex = currentCaseIndex - 1;
    if (prevIndex >= 0) {
      navigateToCase(prevIndex);
    }
  };

  // Add validation function — config-driven per modality
  const validateACRForm = (acrValues: Record<string, string>) => {
    const missing = acrConfig.requiredFields.filter(key => !acrValues[key]);
    if (missing.length > 0) {
      setValidationMessage(
        `There are still some unfinished cases.\n Finish training and see the results?`
      );
      setShowValidationModal(true);
      return false;
    }
    return true;
  };

  const UserPreferencesModal = customizationService.getCustomization(
    'ohif.userPreferencesModal'
  ) as Types.MenuComponentCustomization;

  const menuOptions = [
    // {
    //   title: AboutModal?.menuTitle ?? t('Header:About'),
    //   icon: 'info',
    //   onClick: () =>
    //     show({
    //       content: AboutModal,
    //       title: AboutModal?.title ?? t('AboutModal:About OHIF Viewer'),
    //       containerClassName: AboutModal?.containerClassName ?? 'max-w-md',
    //     }),
    // },
    {
      title: UserPreferencesModal.menuTitle ?? t('Header:Preferences'),
      icon: 'settings',
      onClick: () =>
        show({
          content: UserPreferencesModal,
          title: UserPreferencesModal.title ?? t('UserPreferencesModal:User preferences'),
          containerClassName:
            UserPreferencesModal?.containerClassName ??
            'flex max-w-4xl p-6 flex-col max-h-[80vh] overflow-auto',
        }),
    },
    // Customize Viewport Overlay is admin/faculty-only. Students see the
    // admin-configured fields (delivered via case data) and cannot change
    // them. Faculty/admin saves write back to the (subspec, modality) row
    // in the admin overlay-config table — see the close handler below.
    ...(userType !== 'student'
      ? [
          {
            title: 'Customize Viewport Overlay',
            icon: 'settings',
            onClick: () => setShowOverlayFieldsModal(true),
          },
        ]
      : []),
  ];

  if (appConfig.oidc) {
    menuOptions.push({
      title: t('Header:Logout'),
      icon: 'power-off',
      onClick: async () => {
        navigate(`/logout?redirect_uri=${encodeURIComponent(window.location.href)}`);
      },
    });
  }

  // Fetch case details for faculty (admin sees a single case, not the full module case list)
  const fetchFacultyCaseDetails = async () => {
    if (!caseId) {
      return;
    }
    try {
      const result = await apiCall(() =>
        apiService.get(isUserFacultyAnswer ? `/user/faculty/cases/${caseId}` : `/admin/cases/${caseId}`)
      );
      if (result.success) {
        const caseData = result.data?.data;
        if (caseData) {
          const facultyCaseTitle = caseData.folder_name || caseData.case_id || '';
          (window as any).__currentCaseTitle = facultyCaseTitle;
          // Mirror to the UI state store so the StudyBrowser sidebar can show
          // the case title (reactive — see PanelStudyBrowser).
          setUIState('caseTitle', facultyCaseTitle);
          setUIState('subSpecialitySlug', caseData.sub_speciality_slug || null);
          setUIState('modalitySlug', caseData.modality_slug || null);
          setCaseHistoryText(caseData.case_history || '');
          const overlayFields = Array.isArray(caseData.viewer_overlay_fields)
            ? caseData.viewer_overlay_fields
            : ['patient_age', 'case_id', 'view'];
          useOverlayFieldsStore.getState().setSelectedFields(overlayFields);
        }
      }
    } catch (error) {
      console.error('Error fetching faculty case details:', error);
    }
  };

  // Faculty next/previous WITHIN a case set. Loads the set's full ordered case list so the same
  // bottom-bar navigation students use becomes available. Only runs when `caseSetId` is present —
  // which is the case ONLY when a case was opened from a folder/case set, so "My all cases" is
  // excluded. This runs IN ADDITION to fetchFacultyCaseDetails (which still loads the current case's
  // title/slugs/history/overlays); it only populates the sibling list + index for navigation.
  const fetchFacultyCaseSetList = async () => {
    if (!caseSetId) {
      return;
    }
    setIsLoadingCases(true);
    setCaseListError(null);
    try {
      const result = await apiCall(() =>
        apiService.get(`/user/faculty/case-sets/${caseSetId}/case-nav`)
      );
      if (result.success) {
        const rawCases = result.data?.data?.cases || [];
        // The faculty viewer identifies a case by its Cases primary key `id` (the launch passes
        // caseId = item.id, not the case_id column). The shared index/navigation logic keys on
        // `case_id`, so expose the PK `id` as `case_id` here. `navigateToCase` then rebuilds the URL
        // with caseId = PK id, keeping faculty case resolution correct after each jump.
        const cases = rawCases.map(c => ({ ...c, case_id: c.id }));
        setCaseList(cases);
        const currentIndex = cases.findIndex(c => c.case_id === +caseId);
        setCurrentCaseIndex(currentIndex >= 0 ? currentIndex : 0);
      }
    } catch (error) {
      console.error('Error fetching faculty case-set navigation list:', error);
    } finally {
      setIsLoadingCases(false);
    }
  };

  // Fetch case list/details on mount
  useEffect(() => {
    if (userType === 'student') {
      fetchCaseList();
    } else if (userType === 'faculty') {
      fetchFacultyCaseDetails();
      // Opened from a folder/case set → also load the set's ordered cases for next/previous nav.
      if (caseSetId) {
        fetchFacultyCaseSetList();
      }
    }
  }, [courseId, moduleId, caseId, userType, isFellowship, programId, caseSetId]);

  // Case Notes (all cases) — load the scope-resolved note. Faculty/admin edit it; students read it.
  // Student + isPreview resolve the note by their (course/fellowship → case set) scope; a faculty uses
  // the faculty endpoint (case-set note with master fallback) or the admin endpoint for the master note.
  const fetchCaseNote = async () => {
    if (!caseId) {
      return;
    }
    try {
      let url: string;
      if (userType === 'student' || isPreview) {
        const noteQuery = isFellowship
          ? buildFellowshipQuery({ isFellowship, programId, phaseId, moduleId })
          : `?course_id=${encodeURIComponent(urlCourseId ?? '')}&module_id=${encodeURIComponent(moduleId ?? '')}`;
        url = `/user/cases/faculty-note/${caseId}${noteQuery}`;
      } else if (isUserFacultyAnswer) {
        url = `/user/faculty/cases/${caseId}/notes${facultyScopeQuery}`;
      } else {
        url = `/admin/cases/${caseId}/notes`;
      }
      const result = await apiCall(() => apiService.get(url));
      if (result.success) {
        setCaseNotesText(result.data?.data?.notes || '');
      }
    } catch (error) {
      console.error('Error fetching case note:', error);
    }
  };

  useEffect(() => {
    fetchCaseNote();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseId, userType, isPreview, isFellowship, programId, courseId, moduleId, caseSetId, answerAuth]);

  // Load the single global case report (one per case, no course/case-set scope). Endpoint depends on
  // the actor: students/preview read /user/cases, faculty-workspace reads /user/faculty, the
  // admin-launched flow reads /admin/cases.
  const fetchReport = async () => {
    if (!caseId) {
      return;
    }
    try {
      let url: string;
      if (userType === 'student' || isPreview) {
        url = `/user/cases/report/${caseId}`;
      } else if (isUserFacultyAnswer) {
        url = `/user/faculty/cases/${caseId}/report`;
      } else {
        url = `/admin/cases/${caseId}/report`;
      }
      const result = await apiCall(() => apiService.get(url));
      if (result.success) {
        setReportHtml(result.data?.data?.report || '');
        setReportCanEdit(!!result.data?.data?.can_edit);
      }
    } catch (error) {
      console.error('Error fetching case report:', error);
    }
  };

  useEffect(() => {
    fetchReport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseId, userType, isPreview, isUserFacultyAnswer]);

  // Report edit permission comes authoritatively from the GET (can_edit): admin & master/case-owner
  // faculty → editable; case-set faculty, students, preview → read-only. Save hits /admin for the
  // admin-launched flow and /user/faculty for the master faculty in the workspace.
  const canEditReport = !isPreview && reportCanEdit;

  const handleSaveReport = async (html: string, removedImagePaths: string[] = []) => {
    try {
      const result = await apiCall(() =>
        isUserFacultyAnswer
          ? apiService.post(`/user/faculty/cases/${caseId}/report`, { report: html, removed_image_paths: removedImagePaths })
          : apiService.patch(`/admin/cases/${caseId}/report`, { report: html, removed_image_paths: removedImagePaths })
      );
      if (result.success) {
        setReportHtml(html);
      }
    } catch (error) {
      console.error('Error saving case report:', error);
    }
  };

  /**
   * Upload one image for the rich-text report/note editor. Routes to the faculty or admin endpoint
   * (multipart), passing the target ('report' | 'note') and the current case set for case-set notes.
   * Returns { url, path } for the editor to embed (url = presigned, path = stored blob path).
   */
  const uploadRichTextImage =
    (target: 'report' | 'note') =>
    async (file: File): Promise<{ url: string; path: string }> => {
      const form = new FormData();
      form.append('image', file);
      form.append('target_type', target);
      if (target === 'note' && isUserFacultyAnswer && caseSetId) {
        form.append('case_set_id', String(caseSetId));
      }
      const base = isUserFacultyAnswer ? `/user/faculty/cases/${caseId}/rich-text-image` : `/admin/cases/${caseId}/rich-text-image`;
      const result = await apiCall(() => apiService.upload(base, form));
      if (!result.success || !result.data?.data?.url) {
        throw new Error(result?.data?.message || 'Image upload failed');
      }
      return { url: result.data.data.url, path: result.data.data.path };
    };

  /**
   * Delete one report/note image from Azure the instant the user removes it via the editor's hover ×,
   * with or without saving. Best-effort: the Save-time reconcile is the backstop if this fails.
   */
  const deleteRichTextImage =
    (target: 'report' | 'note') =>
    async (path: string): Promise<void> => {
      const body: Record<string, unknown> = { path, target_type: target };
      if (target === 'note' && isUserFacultyAnswer && caseSetId) {
        body.case_set_id = caseSetId;
      }
      const base = isUserFacultyAnswer
        ? `/user/faculty/cases/${caseId}/rich-text-image/remove`
        : `/admin/cases/${caseId}/rich-text-image/remove`;
      await apiCall(() => apiService.post(base, body));
    };

  const viewportComponents = viewports.map(getViewportComponentData);

  // Auto-compose key findings for the Lexa form from current OHIF state.
  // Goal: feed Gemini natural-language prose (not key=value debug dumps) that
  // a radiologist would actually write, including each ROI's full BI-RADS
  // form. The user can still edit before submitting.
  const lexaKeyFindings = useMemo(() => {
    const humanizeKey = (k: string): string =>
      k
        .replace(/([A-Z])/g, ' $1')
        .replace(/_/g, ' ')
        .replace(/^./, c => c.toUpperCase())
        .trim();
    const acrLabelMap: Record<string, string> = {
      acr: 'Breast density',
      bpe: 'BPE',
      r: 'Right BI-RADS',
      l: 'Left BI-RADS',
      overall_birads: 'Overall BI-RADS',
    };

    const lines: string[] = [];

    // Opening sentence — view type + modality.
    const isScreening = currentViewType === 'screening';
    const study = `${isScreening ? 'Screening' : 'Diagnostic'} study${
      modalitySlug ? ` performed on ${modalitySlug}` : ''
    }.`;
    lines.push(study);

    // ACR / BI-RADS summary as a single sentence with friendly labels.
    const acrParts: string[] = [];
    Object.entries(studentAcrValues || {}).forEach(([k, v]) => {
      if (v === undefined || v === null || String(v).trim() === '') {
        return;
      }
      const label = acrLabelMap[k] || humanizeKey(k);
      acrParts.push(`${label}: ${v}`);
    });
    if (acrParts.length) {
      lines.push(`Overall assessment — ${acrParts.join('; ')}.`);
    }

    // NOTE: case_history used to be appended here as "Clinical history: …".
    // It now flows to the Lexa panel via the dedicated
    // `defaultAdditionalDetails` prop and is sent to Gemini as
    // `additionalClinicalDetails` instead — same information, correct field,
    // and visible to the user in the "Additional clinical details" textarea
    // where they can edit it before generating.

    // Per-marker findings — one labeled paragraph each. The marker label
    // (e.g. "ROI" vs "Lesion") is sourced from the SAME question-modal
    // config the student saw when filling the form, so terminology stays
    // consistent end-to-end and any future modality just needs its own
    // titlePrefix in questionModalConfigs.ts — no changes here. Empty
    // form_data entries (annotation drawn but no BI-RADS form filled yet)
    // are shown as "no findings recorded" rather than skipped, so Gemini
    // knows a marker exists at that position.
    // Pull the same config the student saw; the field list is the source
    // of truth for which keys belong on the report. Walking the config
    // (instead of `Object.entries(form)`) lets us emit "N/A" for any
    // expected field the user left blank — required by the Lexa flow
    // since 2026-05-13, when all non-BI-RADS fields became optional. The
    // "N/A" only lives inside this Lexa prompt; the saved form_data row
    // in MySQL still stores the empty string (no DB writes happen here).
    const modalityCfg = (() => {
      try {
        return getQuestionModalConfig(subSpecialitySlug, modalitySlug);
      } catch {
        return undefined;
      }
    })();
    const markerSingular = modalityCfg?.titlePrefix || 'ROI';
    const markerHeadingNoun = markerSingular === 'ROI' ? 'Region of interest' : markerSingular;
    const markerHeading = `${markerHeadingNoun} findings`;

    const isEmptyValue = (v: unknown): boolean =>
      v === '' || v === null || v === undefined || (Array.isArray(v) && v.length === 0);

    const validRois = (roiFormDataList || []).filter(Boolean);
    if (validRois.length > 0) {
      lines.push('');
      lines.push(
        `${markerHeading} (${validRois.length} ${markerSingular.toLowerCase()}${validRois.length > 1 ? 's' : ''}):`
      );
      validRois.forEach((form, idx) => {
        const markerLabel = `${markerSingular}-${idx + 1}`;

        // Form never submitted (still null or stripped to {}): keep the
        // legacy short-form line — Gemini can tell this annotation has no
        // form attached at all (different signal than "submitted but
        // every field blank").
        if (!form || Object.keys(form).length === 0) {
          lines.push(`${markerLabel}: no findings recorded.`);
          return;
        }

        // Build parts off the config's field list, falling back to the
        // form's own keys if the config is missing (very defensive — every
        // modality we ship has a config, but a future stray slug must not
        // throw here).
        const fieldKeys: string[] = modalityCfg?.fields?.map(f => f.key) ?? [];
        const remarks = (form as Record<string, unknown>).remarks;
        const parts: string[] = [];
        const seen = new Set<string>();

        const pushPart = (k: string) => {
          if (k === 'id' || k === 'remarks' || seen.has(k)) {
            return;
          }
          seen.add(k);
          const raw = (form as Record<string, unknown>)[k];
          const value = isEmptyValue(raw)
            ? 'N/A'
            : Array.isArray(raw)
              ? raw.join(', ')
              : String(raw);
          parts.push(`${humanizeKey(k)}: ${value}`);
        };

        // Config order first (so output reads in the same order the user
        // saw on screen).
        fieldKeys.forEach(pushPart);
        // Then any form-only keys we didn't already cover (legacy data /
        // newer keys not yet in the config) — extracted values only, no
        // N/A spam since we don't know if these fields are expected.
        Object.entries(form as Record<string, unknown>).forEach(([k, v]) => {
          if (seen.has(k) || k === 'id' || k === 'remarks') {
            return;
          }
          if (isEmptyValue(v)) {
            return;
          }
          seen.add(k);
          parts.push(`${humanizeKey(k)}: ${Array.isArray(v) ? v.join(', ') : String(v)}`);
        });

        if (parts.length === 0 && !remarks) {
          lines.push(`${markerLabel}: no findings recorded.`);
        } else {
          lines.push(
            `${markerLabel} — ${parts.join('; ')}.${remarks ? ` Remarks: ${remarks}.` : ''}`
          );
        }
      });
    }

    return lines.join('\n');
  }, [currentViewType, modalitySlug, subSpecialitySlug, studentAcrValues, roiFormDataList]);

  // The initial /annotation-measurements GET runs once at mount, so any
  // annotation drawn + form filled in THIS session never lands in
  // roiFormDataList — Lexa's Key Findings would then look empty. Refetch
  // on every Lexa-panel open so the form data list reflects everything
  // the student has saved up to "now". One small GET; cheap.
  useEffect(() => {
    if (lexaPanelMode === null) {
      return;
    }
    if (!caseId || !moduleId) {
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const url = isPreview
          ? `/user/cases/evaluation/preview-measurements/${urlCourseId}/${moduleId}/${caseId}/${studentId}${buildFellowshipQuery({ isFellowship, programId, phaseId, moduleId })}`
          : userType === 'student'
            ? `/user/cases/annotation-measurements/${urlCourseId}/${moduleId}/${caseId}/${studentId}${buildFellowshipQuery({ isFellowship, programId, phaseId, moduleId })}`
            : isUserFacultyAnswer
              ? `/user/faculty/cases/annotation-measurements/${caseId}/${facultyId}${facultyScopeQuery}`
              : `/admin/cases/annotation-measurements/${caseId}/${facultyId}`;
        const result = await apiCall(() => apiService.get(url));
        if (cancelled || !result.success) {
          return;
        }
        const { data } = result.data as any;
        if (Array.isArray(data)) {
          setRoiFormDataList(data.map((it: any) => it?.form_data ?? null));
        }
      } catch (err) {
        console.error('Lexa: failed to refresh ROI form data list', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    lexaPanelMode,
    caseId,
    moduleId,
    urlCourseId,
    studentId,
    facultyId,
    userType,
    isPreview,
    isFellowship,
    programId,
    phaseId,
  ]);

  const lexaDefaultScenario =
    currentViewType === 'screening' ? 'Routine Screening' : 'Diagnostic Evaluation';

  // Resolve the human-friendly case label. Student path uses caseList from
  // the module fetch (case_title); faculty path uses the window-stashed
  // value set in fetchFacultyCaseDetails. Falls back to caseId so the field
  // is never empty.
  const lexaCaseName = useMemo(() => {
    const fromList = caseList[currentCaseIndex]?.case_title;
    if (fromList) {
      return String(fromList);
    }
    const fromWindow = (window as any).__currentCaseTitle;
    if (fromWindow) {
      return String(fromWindow);
    }
    return caseId ? `Case ${caseId}` : '';
  }, [caseList, currentCaseIndex, caseId]);

  // Faculty-dashboard flow: submit the BI-RADS answer for the master/default OR for the
  // selected courses of this case set, via the /user/faculty answer endpoint.
  // Gather the faculty's drawn annotations (+ their BI-RADS form answers) for the Submit payload.
  // The user-faculty flow doesn't save per change, so we collect from the live measurement state
  // here. The backend replaces this faculty's annotations for the target scope with these rows.
  const gatherFacultyAnnotations = (): Array<Record<string, unknown>> => {
    try {
      const measurements = servicesManager.services.measurementService.getMeasurements?.() || [];
      // Only CircleROI is persisted. Any other tool (freehand ROI, length, …) the faculty drew is
      // draw-only and must never be sent to the backend (freehand point arrays are huge and broke
      // the answer query — ER_OUT_OF_SORTMEMORY).
      return measurements
        .filter((m: any) => m.toolName === 'CircleROI')
        .map((m: any) => {
        let annotationData: unknown = null;
        try {
          annotationData = csAnnotation.state.getAnnotation(m.uid) ?? null;
        } catch {
          annotationData = null;
        }
        return {
          measurement_uid: m.uid,
          tool_name: m.toolName ?? null,
          measurement_data: m,
          annotation_data: annotationData,
          form_data: facultyFormByUidRef.current.get(m.uid) ?? null,
        };
      });
    } catch {
      return [];
    }
  };

  const submitFacultyUserAnswer = async (scope: 'master' | 'caseset', setIds: number[]) => {
    setSubmittingFacultyAnswer(true);
    try {
      const body: Record<string, unknown> = {
        study_instance_uid: StudyInstanceUIDs,
        scope,
        view_type: viewType,
        result_data: studentAcrValues,
        annotations: gatherFacultyAnnotations(),
        // Screening: the case-level recall decision (diagnostic cases carry no recall).
        ...(currentViewType === 'screening' ? { is_recall: facultyRecall } : {}),
        // Case-set scope: the selected case sets. One answer per set, shared by every course that
        // uses the set — so no course is sent.
        ...(scope === 'caseset' ? { case_set_ids: setIds } : {}),
      };
      const result = await apiCall(() => apiService.post(`/user/faculty/cases/${caseId}/answer`, body));
      if (!result.success) {
        console.error('Failed to submit faculty answer:', (result as any).error);
      }
    } catch (e) {
      console.error('Submit faculty answer failed', e);
    } finally {
      setSubmittingFacultyAnswer(false);
      setCoursePickerOpen(false);
      setSelectedSetIds([]);
      setFacultyRecall(false);
      setUIState('addAnswerClicked', false);
    }
  };

  const handleSubmitAnswer = async () => {
    // Faculty-dashboard flow: open the case-set picker (the answer saves per selected set on confirm).
    if (isUserFacultyAnswer) {
      try {
        const result = await apiCall(() =>
          apiService.get(`/user/faculty/cases/${caseId}/answer-context`)
        );
        const ctx = (result?.data as any)?.data;
        const targets = (ctx?.targets ?? []) as typeof answerTargets;
        setAnswerTargets(targets);
        setIsMasterFaculty(!!ctx?.is_master_faculty);
        // Pre-select the case set this viewer was opened from (if any).
        setSelectedSetIds(
          caseSetId ? targets.filter(t => `${t.case_set_id}` === `${caseSetId}`).map(t => t.case_set_id) : []
        );
      } catch (e) {
        console.error('Failed to load answer context', e);
        setAnswerTargets([]);
        setSelectedSetIds([]);
        setIsMasterFaculty(false);
      }
      setCoursePickerOpen(true);
      return;
    }

    const body = {
      course_id: courseId,
      module_id: moduleId,
      case_id: caseId,
      student_id: '',
      result_data: studentAcrValues,
      view_type: viewType,
      user_type: userType,
      faculty_id: '',
      study_instance_uid: StudyInstanceUIDs,
    };

    body.faculty_id = facultyId;
    delete body.student_id;
    if (isAddAnswerClicked) {
      const result = await apiCall(() => apiService.post('/admin/cases/case-answer', body));
      if (!result.success) {
        console.error('Failed to submit answer:', (result as any).error);
      }
    }
    setUIState('addAnswerClicked', false);
  };

  const handleFinalSubmit = async () => {
    try {
      // Call the API first. For fellowship cases we add program/phase
      // context and fellowship_curriculum_module_id so the backend writes
      // to the fellowship-scoped row in case_result_module_attempt instead
      // of the flat-course shape.
      const body: Record<string, unknown> = {
        student_id: studentId,
        ...(isFellowship
          ? buildFellowshipBody({ isFellowship, programId, phaseId, moduleId })
          : { module_id: moduleId }),
      };

      const result = await apiCall(() =>
        apiService.post('/user/cases/final-submit/case-type', body)
      );

      if (result.success) {
        // Only navigate if API call is successful
        setShowValidationModal(false);

        const currentParams = new URLSearchParams(window.location.search);

        navigate({
          pathname: '/results',
          search: currentParams.toString(),
        });
      }
    } catch (error) {
      console.error('Error submitting case type:', error);
    }
  };

  return (
    <div>
      <ViewerHeader
        hotkeysManager={hotkeysManager}
        extensionManager={extensionManager}
        servicesManager={servicesManager}
        appConfig={appConfig}
        acrValues={studentAcrValues}
        caseNavigation={{
          currentIndex: currentCaseIndex,
          totalCases: caseList.length,
          canGoNext: currentCaseIndex < caseList.length - 1,
          canGoPrevious: currentCaseIndex > 0,
          isLoading: isLoadingCases,
          currentCase: caseList[currentCaseIndex] || null,
          error: caseListError,
        }}
        onNextCase={handleNextCase}
        onPreviousCase={handlePreviousCase}
        onToggleStudiesPanel={() => {
          // Use the ResizablePanel API callbacks to properly expand/collapse
          if (leftPanelClosedState) {
            onLeftPanelOpen();
          } else {
            onLeftPanelClose();
          }
        }}
        hasLeftPanels={hasLeftPanels}
        leftPanelClosedState={leftPanelClosedState}
        moduleTitle={moduleTitle}
      />
      <div
        className="relative flex w-full flex-row flex-nowrap items-stretch overflow-hidden bg-black"
        style={{ height: 'calc(100vh - 130.5px' }}
      >
        <React.Fragment>
          {showLoadingIndicator && <LoadingIndicatorProgress className="h-full w-full bg-black" />}
          <ResizablePanelGroup {...resizablePanelGroupProps}>
            {/* LEFT sidebar is rendered as a floating overlay below (outside
                ResizablePanelGroup) so it slides ON TOP of the viewport instead
                of resizing it. Resizing the viewport is what was causing the
                cornerstone canvas re-render flicker. */}
            {/* TOOLBAR + GRID */}
            <ResizablePanel {...resizableViewportGridPanelProps}>
              <div className="flex h-full flex-1 flex-col">
                <div
                  className="relative flex h-full flex-1 items-center justify-center overflow-hidden bg-black"
                  onMouseEnter={handleMouseEnter}
                >
                  <ViewportGridComp
                    servicesManager={servicesManager}
                    viewportComponents={viewportComponents}
                    commandsManager={commandsManager}
                  />
                </div>
              </div>
            </ResizablePanel>
            {hasRightPanels ? (
              <>
                {/* Hide the resize handle for right panel - panel is always hidden */}
                {false && (
                  <ResizableHandle
                    onDragging={onHandleDragging}
                    disabled={!rightPanelResizable}
                    className={resizableHandleClassName}
                  />
                )}
                <ResizablePanel {...resizableRightPanelProps}>
                  <SidePanelWithServices
                    side="right"
                    isExpanded={false}
                    servicesManager={servicesManager}
                    {...rightPanelProps}
                  />
                </ResizablePanel>
              </>
            ) : null}
          </ResizablePanelGroup>
          {/* Floating LEFT sidebar overlay. translateX is GPU-accelerated and
              does NOT trigger layout on the viewport, so the cornerstone canvas
              keeps its pixel buffer and there's no flicker. Width is kept
              compact (260px) so more space stays available for the viewport;
              when closed, the wrapper sits one full width off-screen so its
              content can't bleed onto the viewport. */}
          {hasLeftPanels && (
            <div
              className="biedx-floating-sidebar absolute left-0 top-0 bottom-0 z-30 bg-[#0B0A0A]"
              style={{
                width: '260px',
                transform: leftPanelClosedState ? 'translateX(-100%)' : 'translateX(0)',
                transition: 'transform 320ms cubic-bezier(0.32, 0.72, 0, 1)',
                willChange: 'transform',
                pointerEvents: leftPanelClosedState ? 'none' : 'auto',
              }}
            >
              {/* isExpanded is hard-coded to true so the SidePanel keeps its
                  full-content rendering throughout the slide-in AND slide-out.
                  Visibility is driven entirely by the wrapper's transform —
                  letting the SidePanel switch to its (empty) closed-state
                  rendering mid-animation would make the panel appear blank
                  while it's sliding out. */}
              <SidePanelWithServices
                side="left"
                isExpanded={true}
                servicesManager={servicesManager}
                {...leftPanelProps}
              />
            </div>
          )}
        </React.Fragment>
      </div>
      <IconPresentationProvider
        size="large"
        IconContainer={ToolButton}
      >
        {/* Bottom Bar - Fixed at bottom with proper alignment */}
        <div className="bg-bkg-full fixed bottom-0 left-0 right-0 z-50 flex h-[66.5px] items-center justify-between border-t border-white/10 py-2.5 px-7 shadow-lg">
          {/* Left Section */}
          <div className="flex items-center gap-4">
            {/* Settings Dropdown */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-primary h-10 w-10 rounded-lg"
                  style={{
                    backgroundColor: '#232323',
                  }}
                  onMouseEnter={e => {
                    e.currentTarget.style.backgroundColor = '#2E2E2E';
                  }}
                  onMouseLeave={e => {
                    e.currentTarget.style.backgroundColor = '#232323';
                  }}
                  onFocus={e => {
                    e.currentTarget.style.backgroundColor = '#2E2E2E';
                  }}
                  onBlur={e => {
                    e.currentTarget.style.backgroundColor = '#232323';
                  }}
                >
                  <Icons.GearSettings />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {menuOptions.map((option, index) => {
                  const IconComponent = option.icon
                    ? Icons[option.icon as keyof typeof Icons]
                    : null;
                  return (
                    <DropdownMenuItem
                      key={index}
                      onSelect={option.onClick}
                      className="flex items-center gap-2 py-2"
                    >
                      {IconComponent && (
                        <span className="flex h-4 w-4 items-center justify-center">
                          <Icons.ByName name={IconComponent.name} />
                        </span>
                      )}
                      <span className="flex-1">{option.title}</span>
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>

            <Button
              variant="ghost"
              onClick={() => setShowInstructionsModal(true)}
              className="inline-flex h-auto gap-2 rounded-lg bg-[#232323] py-2 px-4 font-medium text-white hover:bg-[#2e2e2e] disabled:opacity-50"
              title="Instructions"
            >
              {/* Info (i) icon — Instructions. */}
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="24"
                height="24"
                viewBox="0 0 24 24"
                fill="none"
              >
                <circle cx="12" cy="12" r="9.25" stroke="white" strokeWidth="1.5" />
                <path d="M12 11V16.5" stroke="white" strokeWidth="1.5" strokeLinecap="round" />
                <circle cx="12" cy="7.75" r="1" fill="white" />
              </svg>
            </Button>

            {/* Report button — opens the per-case rich-text report. Shown for ALL modalities and both
                view types (no gating). Editable only for admin/master faculty; read-only for case-set
                faculty + students (enforced on the <ReportModal> mount via readOnly/onSave). */}
            <Button
              variant="ghost"
              onClick={() => setShowReportModal(true)}
              className="inline-flex h-auto gap-2 rounded-lg bg-[#232323] py-2 px-4 font-medium text-white hover:bg-[#2e2e2e] disabled:opacity-50"
              title="Report"
            >
              {/* Open-book icon — Report. */}
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="25"
                height="25"
                viewBox="0 0 25 25"
                fill="none"
              >
                <path
                  d="M12.4997 21.875L12.3955 21.7187C11.6719 20.6333 11.3101 20.0906 10.8321 19.6977C10.4089 19.3499 9.92131 19.089 9.39718 18.9298C8.80514 18.75 8.15291 18.75 6.84845 18.75H5.41634C4.24957 18.75 3.66618 18.75 3.22053 18.5229C2.82852 18.3232 2.50981 18.0045 2.31008 17.6125C2.08301 17.1668 2.08301 16.5834 2.08301 15.4167V6.45833C2.08301 5.29156 2.08301 4.70817 2.31008 4.26252C2.50981 3.87052 2.82852 3.55181 3.22053 3.35207C3.66618 3.125 4.24957 3.125 5.41634 3.125H5.83301C8.16656 3.125 9.33334 3.125 10.2246 3.57914C11.0086 3.97861 11.6461 4.61603 12.0455 5.40004C12.4997 6.29134 12.4997 7.45811 12.4997 9.79167M12.4997 21.875V9.79167M12.4997 21.875L12.6039 21.7187C13.3275 20.6333 13.6893 20.0906 14.1673 19.6977C14.5904 19.3499 15.078 19.089 15.6022 18.9298C16.1942 18.75 16.8464 18.75 18.1509 18.75H19.583C20.7498 18.75 21.3332 18.75 21.7788 18.5229C22.1708 18.3232 22.4895 18.0045 22.6893 17.6125C22.9163 17.1668 22.9163 16.5834 22.9163 15.4167V6.45833C22.9163 5.29156 22.9163 4.70817 22.6893 4.26252C22.4895 3.87052 22.1708 3.55181 21.7788 3.35207C21.3332 3.125 20.7498 3.125 19.583 3.125H19.1663C16.8328 3.125 15.666 3.125 14.7747 3.57914C13.9907 3.97861 13.3533 4.61603 12.9538 5.40004C12.4997 6.29134 12.4997 7.45811 12.4997 9.79167"
                  stroke="white"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span className="text-sm">Report</span>
            </Button>

            {/* Case History Button - Faculty (edit mode) or Student (read-only).
                COMMENTED OUT to hide it from the bottom bar. To restore the
                feature, uncomment this block AND the <CaseHistoryModal> mount
                near the end of this file. */}
            {/*
            {((userType === 'faculty' && isAddAnswerClicked) || userType === 'student') && (
              <Button
                variant="ghost"
                onClick={() => setShowCaseHistoryModal(true)}
                className="inline-flex h-auto gap-2 rounded-lg bg-[#232323] py-2 px-4 font-medium text-white hover:bg-[#2e2e2e] disabled:opacity-50"
                title="Case History"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="25"
                  height="25"
                  viewBox="0 0 24 24"
                  fill="none"
                >
                  <path
                    d="M9 5H7C5.89543 5 5 5.89543 5 7V19C5 20.1046 5.89543 21 7 21H17C18.1046 21 19 20.1046 19 19V7C19 5.89543 18.1046 5 17 5H15"
                    stroke="white"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M9 5C9 3.89543 9.89543 3 11 3H13C14.1046 3 15 3.89543 15 5C15 6.10457 14.1046 7 13 7H11C9.89543 7 9 6.10457 9 5Z"
                    stroke="white"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M9 12H15"
                    stroke="white"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                  />
                  <path
                    d="M9 16H13"
                    stroke="white"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                  />
                </svg>
              </Button>
            )}
            */}

            {/* Case Notes button — shown for ALL modalities and both view types (screening + diagnostic),
                exactly like the Report. Editable for admin/master + case-set faculty; read-only for
                students + preview (enforced on the <ReportModal> mount and by the backend on save). */}
            <Button
              variant="ghost"
              onClick={() => setShowCaseNotesModal(true)}
              className="inline-flex h-auto gap-2 rounded-lg bg-[#232323] py-2 px-4 font-medium text-white hover:bg-[#2e2e2e] disabled:opacity-50"
              title="Case Notes"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none">
                <path
                  d="M4 6H20M4 12H20M4 18H14"
                  stroke="white"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span className="text-sm">Notes</span>
            </Button>
          </div>

          {/* //Center Section - Main Toolbar
          <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 transform">
            <div className="bg-bkg-full flex items-center justify-center gap-3 rounded-lg px-4 py-2 shadow-lg">
              <Toolbar buttonSection="primary" />
            </div>
          </div> */}

          <div className="flex items-center gap-4">
            {/* ACR Display Component - Only visible in diagnostic mode */}
            {currentViewType === 'diagnostic' && userType === 'faculty' && isAddAnswerClicked && (
              <ACRDisplay
                studentValues={studentAcrValues}
                facultyValues={facultyAcrValues}
                onValuesChange={values => {
                  // Manual ACR modal "Save" already POSTed these values to
                  // /case-answer. Mark them as the last-saved snapshot so
                  // the auto-save useEffect skips and we don't double-write.
                  lastSavedAcrRef.current = JSON.stringify(values);
                  setStudentAcrValues(values);
                }}
              />
            )}
            {currentViewType === 'diagnostic' && userType === 'student' && (
              <ACRDisplay
                studentValues={studentAcrValues}
                facultyValues={facultyAcrValues}
                onValuesChange={values => {
                  // Manual ACR modal "Save" already POSTed these values to
                  // /case-answer. Mark them as the last-saved snapshot so
                  // the auto-save useEffect skips and we don't double-write.
                  lastSavedAcrRef.current = JSON.stringify(values);
                  setStudentAcrValues(values);
                }}
              />
            )}
          </div>

          {/* Right Section */}
          <div className="flex items-center gap-4">
            {/* Lexa AI compound pill — Generate + Correct in one bordered
                container, separated by a vertical divider. Icon-only (no
                labels) to match the compact controls grouped on this side
                of the toolbar.

                Faculty view: hide until the user enters edit mode by
                clicking "Add Answer". Authoring assistance has no purpose
                before the faculty has committed to writing an answer, and
                showing it pre-edit clutters the read-only review state.
                Students always see it. */}
            {/* COMMENTED OUT to hide Generate Report / Correct Report from the
                bottom bar. To restore, uncomment this block AND the
                <LexaReportingPanel> mount near the end of this file. */}
            {/*
            {(userType !== 'faculty' || isAddAnswerClicked) && (
              <div className="flex items-center overflow-hidden rounded-lg bg-[#232323]">
                <button
                  type="button"
                  onClick={() => setLexaPanelMode('generate')}
                  className="flex h-auto items-center justify-center py-2 px-4 text-white hover:bg-[#2e2e2e]"
                  title="Generate Report (Lexa AI)"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="25"
                    height="25"
                    viewBox="0 0 24 24"
                    fill="none"
                  >
                    <path
                      d="M14 3v4a1 1 0 0 0 1 1h4M5 3h9l5 5v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM9 13h6M9 17h6M9 9h2"
                      stroke="white"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
                <span
                  className="h-6 w-px bg-[#4F4F4F]"
                  aria-hidden="true"
                />
                <button
                  type="button"
                  onClick={() => setLexaPanelMode('correct')}
                  className="flex h-auto items-center justify-center py-2 px-4 text-white hover:bg-[#2e2e2e]"
                  title="Correct Report (Lexa AI)"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="25"
                    height="25"
                    viewBox="0 0 24 24"
                    fill="none"
                  >
                    <path
                      d="M14 3v4a1 1 0 0 0 1 1h4M5 3h9l5 5v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM9 14l2 2 4-4"
                      stroke="white"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              </div>
            )}
            */}

            {/* Case Navigation Buttons */}
            {caseList.length > 1 && (
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  disabled={currentCaseIndex === 0 || isLoadingCases}
                  onClick={handlePreviousCase}
                  className="h-8 w-8 rounded-lg p-2 text-white disabled:opacity-50"
                  title="Previous Case (Ctrl+Left)"
                  style={{
                    backgroundColor: 'transparent',
                  }}
                  onMouseEnter={e => {
                    if (!e.currentTarget.disabled) {
                      e.currentTarget.style.backgroundColor = 'transparent';
                    }
                  }}
                  onMouseLeave={e => {
                    e.currentTarget.style.backgroundColor = 'transparent';
                  }}
                  onFocus={e => {
                    if (!e.currentTarget.disabled) {
                      e.currentTarget.style.backgroundColor = 'transparent';
                    }
                  }}
                  onBlur={e => {
                    e.currentTarget.style.backgroundColor = 'transparent';
                  }}
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M15 18l-6-6 6-6" />
                  </svg>
                </Button>
                <span className="min-w-[60px] rounded-md bg-white/10 px-2 py-1.5 text-center text-sm font-medium text-white">
                  {isLoadingCases ? '...' : `${currentCaseIndex + 1} / ${caseList.length}`}
                </span>
                <Button
                  variant="ghost"
                  disabled={currentCaseIndex === caseList.length - 1 || isLoadingCases}
                  onClick={handleNextCase}
                  className="h-8 w-8 rounded-lg p-2 text-white disabled:opacity-50"
                  title="Next Case (Ctrl+Right)"
                  style={{
                    backgroundColor: 'transparent',
                  }}
                  onMouseEnter={e => {
                    if (!e.currentTarget.disabled) {
                      e.currentTarget.style.backgroundColor = 'transparent';
                    }
                  }}
                  onMouseLeave={e => {
                    e.currentTarget.style.backgroundColor = 'transparent';
                  }}
                  onFocus={e => {
                    if (!e.currentTarget.disabled) {
                      e.currentTarget.style.backgroundColor = 'transparent';
                    }
                  }}
                  onBlur={e => {
                    e.currentTarget.style.backgroundColor = 'transparent';
                  }}
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M9 18l6-6-6-6" />
                  </svg>
                </Button>
              </div>
            )}

            {/* Submit/Add Answer Button */}
            {userType === 'student' && (
              <Button
                variant="default"
                className="h-auto rounded px-4 py-2 text-xl font-medium text-white"
                style={{
                  backgroundColor: 'hsl(var(--highlight))',
                }}
                onClick={() => {
                  if (isPreview) {
                    // Close preview → restore the original /results URL the
                    // user came from (browser-history pop). This avoids
                    // leaking preview-only params (isPreview, caseId,
                    // viewType, preview StudyInstanceUIDs) onto /results.
                    // Fallback for the rare deep-link case where there's no
                    // history entry: go to /results with preview overrides
                    // explicitly stripped.
                    if (window.history.length > 1) {
                      navigate(-1);
                    } else {
                      const stripped = new URLSearchParams(window.location.search);
                      stripped.delete('isPreview');
                      stripped.delete('caseId');
                      stripped.delete('viewType');
                      navigate({ pathname: '/results', search: stripped.toString() });
                    }
                  } else if (validateACRForm(studentAcrValues)) {
                    // Happy path: all required ACR fields filled → hit
                    // /user/cases/final-submit/case-type so the backend
                    // aggregator persists case_result_module_attempt
                    // before we navigate to /results.
                    handleFinalSubmit();
                  }
                }}
              >
                {isPreview ? 'Close' : 'Submit'}
              </Button>
            )}
            {userType === 'faculty' && !isAddAnswerClicked && (
              <Button
                variant="default"
                className="h-auto rounded-[8px] px-4 py-2 text-xl font-medium text-white"
                style={{
                  backgroundColor: 'hsl(var(--highlight))',
                }}
                onClick={() => {
                  setUIState('addAnswerClicked', true);
                }}
              >
                Add Answer
              </Button>
            )}
            {isAddAnswerClicked && (
              <Button
                variant="default"
                className="h-auto rounded-[8px] px-4 py-2 text-xl font-medium text-white"
                style={{
                  backgroundColor: 'hsl(var(--highlight))',
                }}
                onClick={handleSubmitAnswer}
              >
                Submit Answer
              </Button>
            )}

            {/* Faculty-dashboard course picker (user flow): save this case's answer for the
                master/default or the selected courses of the case set. */}
            {coursePickerOpen && (
              <div
                className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/60"
                onClick={() => !submittingFacultyAnswer && setCoursePickerOpen(false)}
              >
                <div
                  className="w-[480px] max-w-[92vw] rounded-xl bg-[#1b1b1b] p-5 text-white shadow-2xl"
                  onClick={e => e.stopPropagation()}
                >
                  <h3 className="mb-1 text-lg font-semibold">Submit answer</h3>
                  <p className="mb-4 text-sm text-white/60">Choose which case set(s) to save this answer for. The same answer applies to every course that uses the set.</p>
                  {answerTargets.length > 0 && (
                    <div className="mb-4">
                      <div className="mb-2 flex items-center justify-between">
                        <span className="text-sm font-medium">Your case sets with this case</span>
                        <button
                          className="text-xs"
                          style={{ color: 'hsl(var(--highlight))' }}
                          onClick={() => setSelectedSetIds(answerTargets.map(t => t.case_set_id))}
                        >
                          Select all
                        </button>
                      </div>
                      <div className="max-h-[220px] divide-y divide-white/5 overflow-y-auto rounded-lg border border-white/10">
                        {answerTargets.map(t => {
                          const checked = selectedSetIds.includes(t.case_set_id);
                          return (
                            <label
                              key={t.case_set_id}
                              className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-white/5"
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setSelectedSetIds(prev =>
                                    checked ? prev.filter(id => id !== t.case_set_id) : [...prev, t.case_set_id]
                                  )
                                }
                              />
                              <span className="flex-1 text-sm">
                                {t.case_set_name}
                                <span className="block text-[11px] text-white/40">
                                  used in {t.course_count} course{t.course_count === 1 ? '' : 's'}
                                </span>
                              </span>
                              {t.answered && <span className="text-[11px] text-green-400">answered</span>}
                            </label>
                          );
                        })}
                      </div>
                      <button
                        disabled={submittingFacultyAnswer || selectedSetIds.length === 0}
                        onClick={() => submitFacultyUserAnswer('caseset', selectedSetIds)}
                        className="mt-3 w-full rounded-lg py-2 text-sm font-semibold text-white disabled:opacity-50"
                        style={{ backgroundColor: 'hsl(var(--highlight))' }}
                      >
                        {submittingFacultyAnswer
                          ? 'Saving…'
                          : `Save for ${selectedSetIds.length} selected set${selectedSetIds.length === 1 ? '' : 's'}`}
                      </button>
                    </div>
                  )}
                  {/* Master/default answer — only the faculty who OWNS the case may set it. */}
                  {isMasterFaculty && (
                    <button
                      disabled={submittingFacultyAnswer}
                      onClick={() => submitFacultyUserAnswer('master', [])}
                      className="w-full rounded-lg border border-white/20 py-2 text-sm font-semibold hover:bg-white/5 disabled:opacity-50"
                    >
                      Save as master (default) answer
                    </button>
                  )}
                  {answerTargets.length === 0 && !isMasterFaculty && (
                    <p className="rounded-lg border border-white/10 bg-white/5 px-3 py-3 text-sm text-white/70">
                      There&apos;s nothing to save here. You can answer this case only for a case set you&apos;re assigned to,
                      and you&apos;re not the faculty who owns this case.
                    </p>
                  )}
                  <button
                    disabled={submittingFacultyAnswer}
                    onClick={() => setCoursePickerOpen(false)}
                    className="mt-2 w-full py-2 text-sm text-white/50 hover:text-white"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* // Undo/Redo Buttons
            <div className="flex items-center gap-2">
              <div className="bg-bkg-full flex items-center justify-center gap-2 rounded-lg px-2 py-1">
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-primary h-7 w-7"
                  onClick={() => {
                    commandsManager.run('undo');
                  }}
                  style={{
                    backgroundColor: '#232323',
                  }}
                  onMouseEnter={e => {
                    e.currentTarget.style.backgroundColor = '#2E2E2E';
                  }}
                  onMouseLeave={e => {
                    e.currentTarget.style.backgroundColor = '#232323';
                  }}
                  onFocus={e => {
                    e.currentTarget.style.backgroundColor = '#2E2E2E';
                  }}
                  onBlur={e => {
                    e.currentTarget.style.backgroundColor = '#232323';
                  }}
                >
                  <Icons.Undo className="h-4 w-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-primary h-7 w-7"
                  onClick={() => {
                    commandsManager.run('redo');
                  }}
                  style={{
                    backgroundColor: '#232323',
                  }}
                  onMouseEnter={e => {
                    e.currentTarget.style.backgroundColor = '#2E2E2E';
                  }}
                  onMouseLeave={e => {
                    e.currentTarget.style.backgroundColor = '#232323';
                  }}
                  onFocus={e => {
                    e.currentTarget.style.backgroundColor = '#2E2E2E';
                  }}
                  onBlur={e => {
                    e.currentTarget.style.backgroundColor = '#232323';
                  }}
                >
                  <Icons.Redo className="h-4 w-4" />
                </Button>
              </div>
            </div> */}
          </div>
        </div>
      </IconPresentationProvider>
      <Onboarding tours={customizationService.getCustomization('ohif.tours')} />
      {/* <InvestigationalUseDialog dialogConfiguration={appConfig?.investigationalUseDialog} /> */}

      {/* Conditional Modal Rendering */}
      {currentViewType === 'diagnostic' && (
        <QuestionAnswerModal
          formData={currentFormData}
          measurementUid={currentMeasurementUid}
          servicesManager={servicesManager}
          open={showMeasurementModal}
          onClose={() => setShowMeasurementModal(false)}
          onUserFacultyAnswerSaved={(uid, savedForm) => {
            // Keep the per-ROI answer until Submit (user-faculty flow doesn't save per change).
            facultyFormByUidRef.current.set(uid, savedForm);
            // Keep roiFormDataList in sync by measurement index so ACR/Lexa aggregation sees it.
            try {
              const measurements = servicesManager.services.measurementService.getMeasurements?.() || [];
              const idx = measurements.findIndex((m: any) => m.uid === uid);
              if (idx >= 0) {
                setRoiFormDataList(prev => {
                  const next = [...prev];
                  while (next.length <= idx) {
                    next.push(null);
                  }
                  next[idx] = savedForm;
                  return next;
                });
              }
            } catch {
              /* non-critical */
            }
          }}
          onBreastDensityChange={value => {
            // ACR breast density = highest BI-RADS density across ALL ROIs.
            // Example: ROI-1=B, ROI-2=C, ROI-3=A → ACR shows C.
            //
            // `roiFormDataList` is captured by closure at render time; it
            // may not yet contain the value the user is currently saving
            // (no optimistic list update in the modal-save path), so we
            // include `value` explicitly as an extra candidate. Anything
            // outside A–D is ignored.
            const DENSITY_RANK: Record<string, number> = { A: 1, B: 2, C: 3, D: 4 };
            const candidates = [
              ...(roiFormDataList || []).map(
                f => (f as Record<string, unknown> | null)?.breastDensity as string | undefined
              ),
              value,
            ].filter((d): d is string => typeof d === 'string' && d in DENSITY_RANK);
            if (candidates.length === 0) {
              return;
            }
            const highest = candidates.reduce(
              (max, cur) => (DENSITY_RANK[cur] > DENSITY_RANK[max] ? cur : max),
              candidates[0]
            );
            setStudentAcrValues(prev => ({
              ...prev,
              acr: highest,
            }));
          }}
          onBiRadsChange={savedForm => {
            // BI-RADS propagation rules (driven by the ACR modality config
            // — `r/l/overall_birads` field keys are the source of truth):
            //
            //   MG / DBT / CEM (config has `r` + `l`):
            //     R = max BI-RADS across ROIs on RIGHT-laterality viewports
            //     L = max BI-RADS across ROIs on LEFT-laterality viewports
            //     Laterality = ImageLaterality of the series each ROI was
            //     drawn on (from DicomMetadataStore).
            //
            //   MR / US (config has `overall_birads`):
            //     overall_birads = max BI-RADS across ALL ROIs
            //     (no laterality split — these forms don't carry a side).
            //
            // BI-RADS rank: 1 < 2 < 4 < 5 (3 is intentionally absent per
            // BIEDX policy).
            const acrFieldKeys = (acrConfig?.fields || []).map(f => f.key);
            const hasR = acrFieldKeys.includes('r');
            const hasL = acrFieldKeys.includes('l');
            const hasOverall = acrFieldKeys.includes('overall_birads');
            if (!hasR && !hasL && !hasOverall) {
              return;
            }

            const BIRADS_RANK: Record<string, number> = { '1': 1, '2': 2, '4': 3, '5': 4 };
            const measurements =
              servicesManager.services.measurementService.getMeasurements?.() || [];

            const getLat = (m: any): 'L' | 'R' | null => {
              if (!m) {
                return null;
              }
              try {
                const instance = DicomMetadataStore.getInstance(
                  m.referenceStudyUID,
                  m.referenceSeriesUID,
                  m.SOPInstanceUID
                );
                const lat = String((instance as any)?.ImageLaterality || '').toUpperCase();
                if (lat === 'L' || lat === 'R') {
                  return lat;
                }
              } catch {
                /* fall through */
              }
              return null;
            };

            // Collect existing ROIs (skipping the one currently being
            // edited, so we don't double-count its stale value alongside
            // the fresh `savedForm`).
            const editedUid = currentMeasurementUid;
            const collected: Array<{ biRads: string; lat: 'L' | 'R' | null }> = [];
            (roiFormDataList || []).forEach((f, idx) => {
              if (!f) {
                return;
              }
              const m = measurements[idx];
              if (m && m.uid === editedUid) {
                return;
              }
              const biRads = (f as Record<string, unknown>).biRads;
              if (typeof biRads !== 'string' || !(biRads in BIRADS_RANK)) {
                return;
              }
              collected.push({ biRads, lat: getLat(m) });
            });

            // Add the fresh submission. For RL modalities we need its
            // laterality, looked up from currentMeasurementUid's series.
            const freshBiRads = savedForm.biRads;
            if (typeof freshBiRads === 'string' && freshBiRads in BIRADS_RANK) {
              const editedMeas = editedUid
                ? servicesManager.services.measurementService.getMeasurement?.(editedUid)
                : null;
              collected.push({ biRads: freshBiRads, lat: getLat(editedMeas) });
            }

            if (collected.length === 0) {
              return;
            }

            const maxRank = (vals: string[]) =>
              vals.reduce((max, cur) => (BIRADS_RANK[cur] > BIRADS_RANK[max] ? cur : max), vals[0]);

            setStudentAcrValues(prev => {
              const next = { ...prev };
              if (hasR || hasL) {
                const rs = collected.filter(c => c.lat === 'R').map(c => c.biRads);
                const ls = collected.filter(c => c.lat === 'L').map(c => c.biRads);
                if (hasR && rs.length > 0) {
                  next.r = maxRank(rs);
                }
                if (hasL && ls.length > 0) {
                  next.l = maxRank(ls);
                }
              }
              if (hasOverall) {
                const all = collected.map(c => c.biRads);
                if (all.length > 0) {
                  next.overall_birads = maxRank(all);
                }
              }
              return next;
            });
          }}
          annotationIndex={currentAnnotationIndex}
        />
      )}

      {currentViewType === 'screening' && (
        <RecallModal
          open={showRecallModal}
          onClose={() => setShowRecallModal(false)}
          servicesManager={servicesManager}
          measurementUid={currentMeasurementUid}
          annotationData={annotationData}
          onUserFacultyRecall={() => {
            // Faculty-dashboard (user) flow: capture "recall this case" now; the decision +
            // annotation are sent per course from the Submit Answer picker (not saved here).
            setFacultyRecall(true);
          }}
        />
      )}
      {/* Validation Modal */}
      {showValidationModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50">
          <div className="bg-popover max-w-[450px] rounded-lg p-6 text-white">
            <div className="mb-4 text-center">
              <p className="text-xl font-medium">{validationMessage}</p>
            </div>
            <div className="flex justify-center gap-4 pt-4">
              <Button
                variant="ghost"
                className="h-auto min-w-[70px] rounded px-4 py-2 font-medium text-white"
                style={{
                  backgroundColor: 'hsl(var(--highlight))',
                }}
                onClick={() => setShowValidationModal(false)}
              >
                No
              </Button>
              <Button
                variant="default"
                className="h-auto min-w-[70px] rounded px-4 py-2 font-medium text-white"
                style={{
                  backgroundColor: 'hsl(var(--highlight))',
                }}
                onClick={handleFinalSubmit}
              >
                Yes, Finish
              </Button>
            </div>
          </div>
        </div>
      )}

      <InstructionModal
        open={showInstructionsModal}
        onClose={() => setShowInstructionsModal(false)}
      />

      {/*
        OverlayFieldsModal is gated by `userType !== 'student'` via the
        menu entry above, so students can't open it. On close (admin/faculty
        only), we upsert the latest selection to
        /admin/viewport-overlay-config for the case's (subspec, modality)
        so it persists for every future student/admin who opens a case in
        that combination — same data the admin panel's Configure Overlay
        modal writes to.
       */}
      <OverlayFieldsModal
        open={showOverlayFieldsModal}
        onClose={() => {
          setShowOverlayFieldsModal(false);
          if (userType === 'student') return;
          if (!subSpecialitySlug || !modalitySlug) return;
          const fields = useOverlayFieldsStore.getState().selectedFields;
          apiCall(() =>
            apiService.post('/admin/viewport-overlay-config', {
              sub_speciality_slug: subSpecialitySlug,
              modality_slug: modalitySlug,
              fields,
            })
          ).catch(err => {
            // Non-fatal — the user's local picks still apply for this
            // session (Zustand state). They'll just need to re-toggle to
            // persist again. Logging suffices; no toast spam.
            console.warn('Overlay config save failed:', err);
          });
        }}
      />

      {/* CaseHistoryModal — commented out along with its bottom-bar button.
          Uncomment both to restore the feature. */}
      {/*
      <CaseHistoryModal
        open={showCaseHistoryModal}
        onClose={() => setShowCaseHistoryModal(false)}
        initialValue={caseHistoryText}
        onSave={
          userType === 'student'
            ? undefined
            : async (value: string) => {
                setCaseHistoryText(value);
                if (caseId) {
                  try {
                    await apiCall(() =>
                      apiService.patch(`/admin/cases/${caseId}/case-history`, {
                        case_history: value,
                      })
                    );
                  } catch (error) {
                    console.error('Error saving case history:', error);
                  }
                }
              }
        }
        readOnly={userType === 'student'}
      />
      */}

      {/* Case Notes modal (all cases). Uses the SAME rich-text editor as the Report (ReportModal),
          so a note is authored and rendered exactly like a report — editable for admin/master faculty
          and case-set faculty (per readOnly), read-only (formatted HTML) for students + preview. */}
      <ReportModal
        open={showCaseNotesModal}
        onClose={() => setShowCaseNotesModal(false)}
        title="Case Notes"
        placeholder="Write the note..."
        emptyText="No note has been added for this case yet."
        initialValue={caseNotesText}
        readOnly={userType === 'student' || isPreview}
        onImageUpload={userType === 'student' || isPreview ? undefined : uploadRichTextImage('note')}
        onImageDelete={userType === 'student' || isPreview ? undefined : deleteRichTextImage('note')}
        onSave={
          userType === 'student' || isPreview
            ? undefined
            : async (value: string, removedImagePaths: string[]) => {
                setCaseNotesText(value);
                if (!caseId) {
                  return;
                }
                try {
                  if (isUserFacultyAnswer) {
                    // Faculty-dashboard flow: case-set note when opened from a set, else the master note.
                    await apiCall(() =>
                      apiService.post(`/user/faculty/cases/${caseId}/notes`, {
                        scope: caseSetId ? 'caseset' : 'master',
                        ...(caseSetId ? { case_set_ids: [Number(caseSetId)] } : {}),
                        notes: value,
                        removed_image_paths: removedImagePaths,
                      })
                    );
                  } else {
                    // Admin-launched viewer: the master note (shared with the master faculty).
                    await apiCall(() =>
                      apiService.patch(`/admin/cases/${caseId}/notes`, { notes: value, removed_image_paths: removedImagePaths })
                    );
                  }
                } catch (error) {
                  console.error('Error saving case note:', error);
                }
              }
        }
      />

      {/* Report modal — one rich-text report per case. Editable only for admin/master faculty
          (canEditReport); read-only (formatted) for case-set faculty + students. */}
      <ReportModal
        open={showReportModal}
        onClose={() => setShowReportModal(false)}
        title="Report"
        initialValue={reportHtml}
        readOnly={!canEditReport}
        onImageUpload={canEditReport ? uploadRichTextImage('report') : undefined}
        onImageDelete={canEditReport ? deleteRichTextImage('report') : undefined}
        onSave={canEditReport ? handleSaveReport : undefined}
      />

      {/* LexaReportingPanel — commented out along with its bottom-bar buttons.
          Uncomment both to restore the feature. */}
      {/*
      <LexaReportingPanel
        open={lexaPanelMode !== null}
        mode={lexaPanelMode || 'generate'}
        onClose={() => setLexaPanelMode(null)}
        userType={userType as string}
        modalitySlug={modalitySlug}
        defaultKeyFindings={lexaKeyFindings}
        defaultAdditionalDetails={caseHistoryText}
        defaultScenario={lexaDefaultScenario}
        defaultCaseName={lexaCaseName}
        defaultPatientAge={patientInfo.age}
        defaultPatientSex={patientInfo.sex}
        courseId={courseId}
        moduleId={moduleId}
        caseId={caseId}
        isFellowship={isFellowship}
        programId={programId}
        phaseId={phaseId}
      />
      */}
    </div>
  );
}

export default ViewerLayout;
