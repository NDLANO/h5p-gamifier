import Util from '@services/util.js';
import { isInstanceTask } from '@services/h5p-util.js';

/** @constant {string[]} MEDIA_MACHINE_NAMES Content types that play sound themselves. */
const MEDIA_MACHINE_NAMES = ['H5P.Audio', 'H5P.Video'];

export default class H5PContent {

  /**
   * @class
   * @param {object} [params] Parameters.
   * @param {number} params.index Index of page.
   * @param {object} params.libraryParams Library parameters for content.
   * @param {object} [callbacks] Callbacks.
   */
  constructor(params = {}, callbacks = {}) {
    this.params = Util.extend({
      libraryParams: {}
    }, params);

    this.callbacks = Util.extend({
      onScored: () => {},
    }, callbacks);

    this.dom = document.createElement('div');
    this.dom.classList.add('h5p-gamifier-content-instance');

    this.initializeInstance();
    this.attachInstance();
  }

  /**
   * Get DOM with H5P exercise.
   * @returns {HTMLElement} DOM with H5P exercise.
   */
  getDOM() {
    return this.dom;
  }

  /**
   * Get xAPI data from exercises.
   * @returns {object} XAPI data objects used to build report.
   */
  getXAPIData() {
    return this.instance?.getXAPIData?.();
  }

  /**
   * Initialize H5P instance.
   */
  initializeInstance() {
    if (this.instance === null || this.instance) {
      return; // Only once, please
    }

    const libraryParams = this.params.libraryParams;

    const machineName = libraryParams?.library?.split?.(' ')[0];

    if (machineName === 'H5P.Video') {
      // Only fit native video formats, guard against missing sources
      const sources = libraryParams.params.sources;
      const hasSources = sources?.length > 0;
      const isVideoFormat = hasSources && ['video/mp4', 'video/webm', 'video/ogg'].includes(sources[0].mime);

      libraryParams.params.visuals = libraryParams.params.visuals ?? {};
      libraryParams.params.visuals.fit = isVideoFormat || false;
    }

    if (machineName === 'H5P.Audio') {
      if (libraryParams.params.playerMode === 'full') {
        libraryParams.params.fitToWrapper = true;
      }
    }

    const previousState =
      this.params.globals
        .get('extras').previousState?.children?.[this.params.index]?.content;

    if (!this.instance) {
      this.instance = H5P.newRunnable(
        libraryParams,
        this.params.globals.get('contentId'),
        undefined,
        true,
        { previousState: previousState }
      );
    }

    if (!this.instance) {
      return;
    }

    if (machineName === 'H5P.Blanks') {
      this.setupAutoCheckDetectionForBlanks(libraryParams);
    }
    else if (machineName === 'H5P.VocabularyDrill') {
      this.setupAutoCheckDetectionForVocabularyDrill(libraryParams);
    }

    // Resize parent when children resize
    this.bubbleUp(
      this.instance,
      'resize',
      this.params.globals.get('mainInstance')
    );

    // Resize children to fit inside parent
    this.bubbleDown(
      this.params.globals.get('mainInstance'),
      'resize',
      [this.instance]
    );

    this.isTaskState = isInstanceTask(this.instance);

    if (this.isTaskState) {
      this.instance.on('xAPI', (event) => {
        this.trackXAPI(event);
      });
    }
  }

  /**
   * Check if content type is task.
   * @returns {boolean} True, if content type is task.
   */
  isTask() {
    return this.isTaskState;
  }

  /**
   * Set up scoring workaround for H5P.Blanks with autocheck enabled.
   * @param {object} libraryParams Library parameters.
   */
  setupAutoCheckDetectionForBlanks(libraryParams) {
    const hasAutoCheck = !!libraryParams.params?.behaviour?.autoCheck;
    if (!hasAutoCheck) {
      return;
    }

    this.contentSpecifics = this.instance.clozes.map((cloze) => cloze.getUserAnswer());

    this.instance.on('xAPI', (event) => {
      if (event.getVerb() !== 'interacted') {
        return; // Interacted is associated with autochecking.
      }

      const isEventFromInstance = new RegExp(this.getId())
        .test(event.getVerifiedStatementValue(['object', 'id']));

      if (!isEventFromInstance) {
        return; // Not an event from the instance directly
      }

      // We need to find out ourselves where the last answer was given and what the result was
      const currentAnswers = this.instance.clozes.map((cloze) => cloze.getUserAnswer());
      const interactedIndex = currentAnswers.findIndex((answer, index) => answer !== this.contentSpecifics[index]);
      this.contentSpecifics = currentAnswers;
      const success = this.instance.clozes[interactedIndex].correct();

      this.callbacks.onScored({ id: this.getId(), score: this.instance.getScore(), success: success });
    });
  }

  /**
   * Set up scoring workaround for H5P.VocabularyDrill with autocheck enabled.
   * @param {object} libraryParams Library parameters.
   */
  setupAutoCheckDetectionForVocabularyDrill(libraryParams) {
    const hasAutoCheck = !!libraryParams.params?.behaviour?.autoCheck;
    if (!hasAutoCheck) {
      return;
    }

    this.instance.on('xAPI', (event) => {
      if (event.getVerb() !== 'interacted') {
        return; // Interacted is associated with autochecking.
      }

      const isEventFromInstance = new RegExp(this.getId())
        .test(event.getVerifiedStatementValue(['object', 'id']));

      if (!isEventFromInstance) {
        return; // Not an event from the instance directly
      }

      this.callbacks.onScored({
        id: this.getId(),
        score: this.instance.getScore(),
        success: this.instance.wasLastInteractionCorrectAnswer()
      });
    });
  }

  /**
   * Make it easy to bubble events from child to parent.
   * @param {object} origin Origin of event.
   * @param {string} eventName Name of event.
   * @param {object} target Target to trigger event on.
   */
  bubbleUp(origin, eventName, target) {
    origin.on(eventName, (event) => {
      // Prevent target from sending event back down
      target.bubblingUpwards = true;

      // Trigger event
      target.trigger(eventName, event);

      // Reset
      target.bubblingUpwards = false;
    });
  }

  /**
   * Make it easy to bubble events from parent to children.
   * @param {object} origin Origin of event.
   * @param {string} eventName Name of event.
   * @param {object[]} targets Targets to trigger event on.
   */
  bubbleDown(origin, eventName, targets) {
    origin.on(eventName, (event) => {
      if (origin.bubblingUpwards) {
        return; // Prevent send event back down.
      }

      targets.forEach((target) => {
        // If not attached yet, some contents can fail (e. g. CP).
        if (this.isAttached) {
          target.trigger(eventName, event);
        }
      });
    });
  }

  /**
   * Track scoring of contents.
   * @param {Event} event Event.
   */
  trackXAPI(event) {
    if (!this.isAttached) {
      return; // Guard to make robust against content types firing xAPI events when not attached
    }

    if (!event || event.getScore() === null) {
      return; // Not relevant
    }

    const isEventFromInstance = new RegExp(this.getId())
      .test(event.getVerifiedStatementValue(['object', 'id']));

    if (!isEventFromInstance) {
      return; // Not an event from the instance directly
    }

    const success = event.getScore() >= this.instance.getMaxScore() ||
      event.getVerifiedStatementValue(['result', 'success']);

    this.callbacks.onScored({ id: this.getId(), score: event.getScore(), success: success });
  }

  /**
   * Get Id.
   * @returns {string|null} Exercise Id or `null` if never instantiated.
   */
  getId() {
    return this.instance.subContentId ?? null;
  }

  /**
   * Attach instance to DOM.
   */
  attachInstance() {
    if (this.isAttached) {
      return; // Already attached. Listeners would go missing on re-attaching.
    }

    this.instance.attach(H5P.jQuery(this.dom));

    const machineName = this.instance?.libraryInfo.machineName;
    if (machineName === 'H5P.Audio') {
      if (!!window.chrome) {
        this.instance.audio.style.height = '54px';
      }
    }
    else if (machineName === 'H5P.CoursePresentation') {
      Util.callOnceVisible(this.dom, () => {
        this.instance.$fullScreenButton?.get(0).remove();
      });
    }
    else if (machineName === 'H5P.InteractiveVideo') {
      Util.callOnceVisible(this.dom, () => {
        this.instance.controls?.$fullscreen.get(0).remove();
      });
    }

    this.isAttached = true;
  }

  /**
   * Show content.
   */
  show() {
    this.dom.classList.remove('display-none');
  }

  /**
   * Hide content.
   */
  hide() {
    this.dom.classList.add('display-none');
  }

  /**
   * Determine whether content is a media content that plays sound itself.
   * @returns {boolean} True, if content is H5P.Audio or H5P.Video.
   */
  isMedia() {
    const machineName = this.params.libraryParams?.library?.split?.(' ')[0];
    return MEDIA_MACHINE_NAMES.includes(machineName);
  }

  /**
   * Pause media playback, e.g. H5P.Video or H5P.Audio, if content supports it.
   */
  pauseMedia() {
    if (!this.isAttached || typeof this.instance?.pause !== 'function') {
      return;
    }

    try {
      this.instance.pause();
    }
    catch {
      // Some players (e.g. YouTube) may not be ready yet, nothing to pause then
    }
  }

  /**
   * Find first focusable element and set focus.
   * @returns {boolean} True if could focus on first child, else false.
   */
  focusFirstChild() {
    const focusableElementsString = [
      'a[href]:not([disabled])',
      'button:not([disabled])',
      'textarea:not([disabled])',
      'input:not([disabled])',
      'select:not([disabled])',
      'video',
      'audio',
      '[tabindex]:not([tabindex="-1"])'
    ].join(', ');

    const firstChild = [...this.dom.querySelectorAll(focusableElementsString)]
      .filter((element) => {
        const disabled = element.getAttribute('disabled');
        return disabled !== 'true' && disabled !== true;
      })
      .shift();

    firstChild?.focus();

    return !!firstChild;
  }

  /**
   * Get content title.
   * @returns {string} Content title.
   */
  getTitle() {
    if (this.instance?.getTitle) {
      return this.instance.getTitle();
    }

    return this.params.libraryParams?.metadata?.title ||
      this.params.dictionary.get('l10n.noTitle');
  }

  /**
   * Check if result has been submitted or input has been given.
   * @returns {boolean} True, if answer was given.
   */
  getAnswerGiven() {
    return this.instance?.getAnswerGiven?.() ?? false;
  }

  /**
   * Get current score.
   * @returns {number} Current score.
   */
  getScore() {
    return this.instance?.getScore?.() ?? 0;
  }

  /**
   * Get maximum possible score.
   * @returns {number} Score necessary for mastering.
   */
  getMaxScore() {
    return this.instance?.getMaxScore?.() ?? 0;
  }

  /**
   * Show solutions.
   */
  showSolutions() {
    /*
     * If not attached yet, some contents can fail (e. g. CP), but contents
     * that are not attached never had a previous state change, so okay
     */
    if (!this.isAttached) {
      this.attachInstance();
    }

    this.instance?.showSolutions?.();
  }

  /**
   * Reset.
   */
  reset() {
    /*
     * If not attached yet, some contents can fail (e. g. CP), but contents
     * that are not attached never had a previous state change, so okay
     */
    if (!this.isAttached) {
      this.attachInstance();
    }

    this.instance?.resetTask?.();
    if (this.instance.libraryInfo.machineName === 'H5P.Blanks') {
      this.contentSpecifics = this.instance.clozes.map(() => false);
    }
  }

  /**
   * Return H5P core's call to store current state.
   * @returns {object} Current state.
   */
  getCurrentState() {
    return this.instance?.getCurrentState?.() || {};
  }
}
