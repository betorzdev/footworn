/* What each event means, in one line: the dashboard writes it under the event's name (the ledger's
   Events, the visits panel). An event with no line here shows its name alone.
   The names are the ones the wired sites send, so a new event there gets its line here.
   A classic script, no dependencies; test/events.test.js. */
(function () {
  'use strict';
  var MEANS = {
    // Any site
    'screen': 'Opened a tab of the site',
    'error': 'The site’s code failed',
    'lang': 'Changed the language',
    'share': 'Shared the site',
    'support': 'Clicked the donation link',
    'github': 'Clicked the link to report a bug',
    'sister': 'Clicked through to the sister site',

    // Bringing a save in, in order
    'import-open': 'Opened the import screen',
    'import-os': 'Changed the system on the import screen',
    'import-read': 'Chose a save and it was read',
    'import-bad': 'Chose a file that could not be read',
    'save-import': 'Finished importing',
    'import-shared': 'Read the game’s achievements file',
    'save-pick': 'Switched profile',

    // Following the save while playing
    'save-link': 'Linked the save, to follow it live',
    'save-sync': 'The page picked up new progress by itself',
    'live-pause': 'Live following stopped',
    'live-resume': 'Tried to resume live following',

    // To the phone
    'phone-open': 'Opened the QR code for the phone',
    'phone-copy': 'Copied the link for the phone',
    'phone-arrive': 'Opened that code or link on the phone',
    'phone-pick': 'Chose which profile to replace on the phone',

    // The map
    'way': 'Asked for the way to one thing',
    'route': 'Asked for a route through several things',
    'map-here': 'Moved the character to set the start',
    'map-icons': 'Switched simple icons on or off',
    'map-room': 'Enlarged a room’s picture',
    'sea': 'Opened Sea of Sorrow on the map',
    'opened': 'New things to get after progress: shown or clicked',
    'run-open': 'Opened the replay of their game',
    'run-play': 'Pressed play on the replay',
    'run-add': 'Added older saves to the replay',

    // Premium
    'premium-plate': 'Saw the premium offer',
    'premium-buy': 'Clicked through to buy premium',
    'premium-key': 'Entered or released a premium key',

    // The rest
    'offline': 'Used the offline download',
    'marks-copy': 'Saved or restored a copy of their marks',
    'reel-order': 'Changed the order of the reelbugs',
    'hornet': 'Clicked Hornet (easter egg)',
    'knight': 'Clicked the Knight (easter egg)',
    'fight-foe': 'Chose an enemy to fight',
    'hall-fight': 'Chose a Hall of Gods fight',
    'pantheon-run': 'Started a pantheon',
    'steam-read': 'Read their Steam achievements',
    'steam-bad': 'Chose a Steam file that could not be read',
    'steam-link': 'Linked the Steam file, to follow it live',
    'beta-close': 'Closed the beta notice (gone)',
    'sos-close': 'Closed the Sea of Sorrow notice (gone)'
  };
  /* '' for one not listed; an event may be called `constructor`. */
  window.FootwornEvents = { means: function (name) { return Object.prototype.hasOwnProperty.call(MEANS, name) ? MEANS[name] : ''; } };
})();
