export type AdFilterMark = {
  // Older versions only stored the location.
  accountId?: PeerId,
  peerId: PeerId,
  mid: number,
  groupedId?: string,
  fingerprint?: string
};

export type AdFilterSettings = {
  enabled: boolean,
  markedMessages: AdFilterMark[]
};

export const AD_FILTER_SETTINGS_INIT: AdFilterSettings = {
  enabled: true,
  markedMessages: []
};
