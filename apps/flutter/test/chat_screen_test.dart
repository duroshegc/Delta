import 'dart:typed_data';

import 'package:delta_flutter/core/api/api_client.dart';
import 'package:delta_flutter/features/auth/auth_api.dart';
import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/discovery/discovery_provider.dart';
import 'package:delta_flutter/features/matches_chat/matches_provider.dart';
import 'package:delta_flutter/features/matches_chat/screens/chat_screen.dart';
import 'package:delta_flutter/features/matches_chat/voice.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'session_test.dart' show MemoryTokenStorage;

class _SignedIn extends AuthNotifier {
  @override
  AuthState build() => const AuthState(
        status: AuthStatus.authenticated,
        user: AuthUser(id: 'me', profileComplete: true),
      );
}

class _Api extends MatchesApi {
  _Api(this.chat) : super(ApiClient(tokenStorage: MemoryTokenStorage()), 'me');

  List<ChatMessage> chat;
  final done = <String>[];

  @override
  Future<void> rateConnection(String conversationId, bool? enjoyed) async {
    done.add('feedback $conversationId $enjoyed');
  }

  @override
  Future<List<MatchSummary>> list() async => const [
        MatchSummary(matchId: 'c1', userId: 'them', displayName: 'Ada', matchedAt: '2026-01-01'),
      ];

  /// Null fails, as an older server does.
  List<ChatStarter>? suggestions;

  @override
  Future<List<ChatStarter>> starters(String conversationId) async => suggestions!;

  @override
  Future<ChatPage> messages(String conversationId, {String? before}) async => ChatPage(chat);

  @override
  Future<void> showTyping(String conversationId, {required bool typing}) async =>
      done.add(typing ? 'typing' : 'stopped');

  @override
  Future<ChatMessage> react(ChatMessage message, String? emoji) async {
    done.add('react ${message.id} $emoji');
    return message.copyWith(reactions: {'me': ?emoji});
  }

  @override
  Future<ChatMessage> unsend(ChatMessage message) async {
    done.add('unsend ${message.id}');
    return ChatMessage(
      id: message.id, matchId: 'c1', isMine: true, text: '', sentAt: message.sentAt, deleted: true,
    );
  }

  @override
  Future<String> uploadVoice(List<int> bytes, Duration length) async {
    done.add('voice ${bytes.length}');
    return 'v1';
  }

  @override
  Future<ChatMessage> sendMessage(
    String conversationId,
    String text, {
    List<String> mediaIds = const [],
    String? replyToId,
    String? starterId,
  }) async {
    done.add('send "$text" $mediaIds $replyToId${starterId == null ? '' : ' $starterId'}');
    return ChatMessage(
      id: 'new', matchId: 'c1', isMine: true, text: text, sentAt: '2026-12-23T11:00:00Z',
    );
  }
}

class _Recorder implements VoiceRecorder {
  bool allowed = true;
  int cancelled = 0;

  @override
  Future<bool> start() async => allowed;

  @override
  Future<void> stop() async {}

  @override
  Future<Uint8List> read() async => Uint8List(7);

  @override
  Future<void> cancel() async => cancelled++;

  @override
  Future<void> dispose() async {}
}

ChatMessage _say(
  String id,
  String text, {
  bool mine = false,
  List<ChatMedia> media = const [],
  bool read = false,
}) =>
    ChatMessage(
      id: id,
      matchId: 'c1',
      isMine: mine,
      text: text,
      sentAt: '2026-12-23T10:0${id.substring(1)}:00Z',
      media: media,
      read: read,
    );

void main() {
  late _Api api;
  late _Recorder recorder;

  Future<void> open(WidgetTester tester, List<ChatMessage> chat, {List<ChatStarter>? starters}) async {
    tester.view
      ..physicalSize = const Size(390, 844)
      ..devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    api = _Api(chat)..suggestions = starters;
    recorder = _Recorder();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          authProvider.overrideWith(_SignedIn.new),
          matchesApiProvider.overrideWithValue(api),
          voiceRecorderProvider.overrideWithValue(recorder),
          memberProvider.overrideWith((ref, id) => throw StateError('offline')),
        ],
        child: const MaterialApp(home: ChatScreen(matchId: 'c1')),
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets('private feedback can be given and cleared without sending a message', (tester) async {
    await open(tester, [_say('m1', 'Hello')]);
    for (final choice in ['Yes', 'No', 'Clear my answer']) {
      await tester.tap(find.byTooltip('More'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Private match feedback'));
      await tester.pumpAndSettle();
      await tester.tap(find.text(choice));
      await tester.pumpAndSettle();
    }
    expect(api.done, ['feedback c1 true', 'feedback c1 false', 'feedback c1 null']);
  });

  testWidgets('suggests what the server says, and tells it what was sent', (tester) async {
    await open(tester, [], starters: [(id: 'owl', text: 'Early bird or night owl?')]);
    expect(find.textContaining('ideal Sunday'), findsNothing);
    await tester.tap(find.text('Early bird or night owl?'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Send'));
    await tester.pumpAndSettle();
    expect(api.done.last, 'send "Early bird or night owl?" [] null owl');
  });

  testWidgets('something of their own is not taken for a suggestion', (tester) async {
    await open(tester, [], starters: [(id: 'owl', text: 'Early bird or night owl?')]);
    await tester.tap(find.text('Early bird or night owl?'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), '');
    await tester.enterText(find.byType(TextField), 'Hey!');
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Send'));
    await tester.pumpAndSettle();
    expect(api.done.last, 'send "Hey!" [] null');
  });

  testWidgets('has suggestions of its own when the server has none', (tester) async {
    await open(tester, []);
    expect(find.text('What does your ideal Sunday look like?'), findsOneWidget);
  });

  testWidgets('a comment on a photo says which photo it is about', (tester) async {
    await open(tester, [
      const ChatMessage(id: 'm1', matchId: 'c1', isMine: true, text: 'Nice dog', sentAt: '2026-12-23T10:01:00Z',
          aboutPhotoUrl: 'https://img/ada'),
      const ChatMessage(id: 'm2', matchId: 'c1', isMine: false, text: 'Great smile', sentAt: '2026-12-23T10:02:00Z',
          aboutPhotoUrl: 'https://img/me'),
    ]);
    expect(find.text("About Ada's photo"), findsOneWidget);
    expect(find.text('About your photo'), findsOneWidget);
    expect(find.text('Great smile'), findsOneWidget);
  });

  testWidgets('answers a message, and says so while writing', (tester) async {
    await open(tester, [_say('m1', 'Tea or coffee?')]);
    await tester.longPress(find.text('Tea or coffee?'));
    await tester.pumpAndSettle();
    expect(find.text('Unsend'), findsNothing);
    await tester.tap(find.text('Reply'));
    await tester.pumpAndSettle();
    expect(find.text('Tea or coffee?'), findsNWidgets(2));

    await tester.enterText(find.byType(TextField), 'T');
    await tester.enterText(find.byType(TextField), 'Tea');
    await tester.pump();
    expect(api.done, ['typing']);
    await tester.tap(find.byTooltip('Send'));
    await tester.pumpAndSettle();
    expect(api.done.last, 'send "Tea" [] m1');
    expect(find.byTooltip('Cancel reply'), findsNothing);
    expect(find.text('Sent'), findsOneWidget);
  });

  testWidgets('reacts from the menu, and takes it back the same way', (tester) async {
    await open(tester, [_say('m1', 'Hello')]);
    for (final tooltip in ['React with 😂', 'Remove 😂']) {
      await tester.longPress(find.text('Hello'));
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip(tooltip));
      await tester.pumpAndSettle();
    }
    expect(api.done, ['react m1 😂', 'react m1 null']);
  });

  testWidgets('unsends only after a yes', (tester) async {
    await open(tester, [_say('m1', 'Oops', mine: true, read: true)]);
    expect(find.text('Read'), findsOneWidget);
    await tester.longPress(find.text('Oops'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Unsend'));
    await tester.pumpAndSettle();
    expect(api.done, isEmpty);
    await tester.tap(find.text('Unsend'));
    await tester.pumpAndSettle();
    expect(api.done, ['unsend m1']);
    expect(find.text('Message deleted'), findsOneWidget);
    expect(find.text('Oops'), findsNothing);
  });

  testWidgets('covers their photos until a tap, and not your own', (tester) async {
    const photo = ChatMedia(id: 'p1', url: 'https://x.test/p.jpg', isVoice: false);
    const own = ChatMedia(id: 'p2', url: 'https://x.test/q.jpg', isVoice: false);
    await open(tester, [
      _say('m1', '', media: const [photo]),
      _say('m2', '', mine: true, media: const [own]),
    ]);
    expect(find.text('Tap to see photo'), findsOneWidget);
    await tester.tap(find.text('Tap to see photo'));
    await tester.pumpAndSettle();
    expect(find.text('Tap to see photo'), findsNothing);
  });

  testWidgets('records a voice message, or drops it', (tester) async {
    await open(tester, [_say('m1', 'Hello')]);
    await tester.tap(find.byTooltip('Record a voice message'));
    await tester.pump();
    expect(find.textContaining('Recording'), findsOneWidget);
    await tester.tap(find.byTooltip('Delete recording'));
    await tester.pumpAndSettle();
    expect(recorder.cancelled, 1);

    await tester.tap(find.byTooltip('Record a voice message'));
    await tester.pump();
    // The length is measured in real time.
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 1100)));
    await tester.tap(find.byTooltip('Send voice message'));
    await tester.pumpAndSettle();
    expect(api.done, ['voice 7', 'send "" [v1] null']);
    expect(find.byTooltip('Record a voice message'), findsOneWidget);
  });

  testWidgets('explains why it cannot record', (tester) async {
    await open(tester, [_say('m1', 'Hello')]);
    recorder.allowed = false;
    await tester.tap(find.byTooltip('Record a voice message'));
    await tester.pumpAndSettle();
    expect(find.textContaining('microphone in Settings'), findsOneWidget);
  });
}
