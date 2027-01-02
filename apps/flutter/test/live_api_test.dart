/// Runs the app's own API layer against a real Delta backend.
/// flutter test test/live_api_test.dart --dart-define=DELTA_E2E_URL=http://127.0.0.1:3000
library;

import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:delta_flutter/core/api/api_client.dart';
import 'package:delta_flutter/features/auth/auth_api.dart';
import 'package:delta_flutter/features/discovery/discovery_provider.dart';
import 'package:delta_flutter/features/live_match/live_match_api.dart';
import 'package:delta_flutter/features/matches_chat/matches_provider.dart';
import 'package:delta_flutter/features/profile/profile_api.dart';
import 'package:delta_flutter/features/profile/profile_models.dart';
import 'package:delta_flutter/features/safety/safety_api.dart';
import 'package:delta_flutter/features/settings/settings_api.dart';
import 'package:delta_flutter/features/wallet/wallet_provider.dart';
import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';

import 'session_test.dart' show MemoryTokenStorage;

const _url = String.fromEnvironment('DELTA_E2E_URL');
const _password = 'Passw0rd!x';

Future<List<int>> _photo() async {
  final recorder = ui.PictureRecorder();
  ui.Canvas(recorder).drawColor(const ui.Color(0xFFC04060), ui.BlendMode.src);
  final image = await recorder.endRecording().toImage(1000, 1000);
  return (await image.toByteData(format: ui.ImageByteFormat.png))!.buffer.asUint8List();
}

/// The start of a recording: enough for the API to know what it is.
final _voice = latin1.encode('\x00\x00\x00\x18ftypM4A \x00\x00hdlr${'\x00' * 8}soun');

class _Member {
  _Member(this.name, this.gender, this.wants);

  final String name;
  final String gender;
  final String wants;
  final storage = MemoryTokenStorage();
  late final client = ApiClient(tokenStorage: storage, baseUrl: _url);
  late String id;

  Future<void> join(String stamp) async {
    final session = await AuthApi(client).signUp('$name.$stamp@example.com', _password, name: name);
    await storage.setTokens(
      accessToken: session.tokens.accessToken,
      refreshToken: session.tokens.refreshToken,
    );
    id = session.user.id;
    expect((await AuthApi(client).me()).profileComplete, isFalse);
    await ProfileApi(client).update(
      ProfileDraft(
        displayName: name,
        birthDate: '1998-05-14',
        gender: gender,
        interestedIn: [wants],
        intent: 'serious',
        bio: 'A real bio for the test',
        interests: const ['Music', 'Food', 'Art'],
        languages: const ['en', 'yo'],
        dealbreakers: const ['intent'],
        prompts: [
          for (final question in promptQuestions.take(promptCount))
            ProfilePrompt(question: question, answer: 'A long enough answer'),
        ],
      ),
    );
    expect((await AuthApi(client).me()).profileComplete, isTrue);
    final photo = await _photo();
    for (var i = 0; i < minPhotos; i++) {
      await ProfileApi(client).uploadPhoto(bytes: photo, fileName: 'photo.png', position: i);
    }
    final beforeSave = await ProfileApi(client).getMine();
    expect(beforeSave!.visible, isFalse);
    expect(beforeSave.missingForVisibility, isEmpty);
    // Saving again is what makes the backend publish the finished profile.
    final saved = await ProfileApi(client).update(const ProfileDraft());
    expect(saved!.visible, isTrue);
    expect(saved.languages, ['en', 'yo']);
    expect(saved.dealbreakers, ['intent']);
  }
}

void main() {
  // It signs people up. On the live server that emails made-up addresses, and
  // the bounces can get our mail account blocked.
  final host = Uri.parse(_url).host;
  if (_url.isNotEmpty && !const ['localhost', '127.0.0.1', '10.0.2.2'].contains(host)) {
    throw StateError('DELTA_E2E_URL must be a server on this computer, not $host');
  }

  // These talk to a real server, which the test binding blocks.
  setUpAll(() => HttpOverrides.global = null);
  final ada = _Member('ada', 'female', 'male');
  final ben = _Member('ben', 'male', 'female');
  late String chatId;

  setUpAll(() async {
    if (_url.isEmpty) return;
    final stamp = DateTime.now().millisecondsSinceEpoch.toString();
    await ada.join(stamp);
    await ben.join(stamp);
  });

  final skip = _url.isEmpty ? 'set DELTA_E2E_URL to run' : null;

  test('mutual likes create a match and a chat', () async {
    final feed = await DiscoveryApi(ada.client).fetchFeed(limit: 50);
    // Not verified yet.
    expect(feed.likes!.left, 5);
    expect(feed.cards.singleWhere((c) => c.userId == ben.id).languages, ['en', 'yo']);
    await ada.client.dio.post<dynamic>('/discovery/view', data: {'targetUserId': ben.id});
    final liked = await DiscoveryApi(ada.client).swipe(ben.id, SwipeDirection.like);
    expect(liked.matched, isFalse);
    expect(liked.likes!.left, feed.likes!.left - 1);
    expect((await DiscoveryApi(ben.client).swipe(ada.id, SwipeDirection.like)).matched, isTrue);

    chatId = (await MatchesApi(ada.client, ada.id).list()).single.matchId;
    final sent = await MatchesApi(ada.client, ada.id).sendMessage(chatId, 'hi ben');
    expect(sent.isMine, isTrue);
    final received = await MatchesApi(ben.client, ben.id).messages(chatId);
    expect(received.messages.single.text, 'hi ben');
    expect(received.messages.single.isMine, isFalse);
    final api = MatchesApi(ada.client, ada.id);
    await api.rateConnection(chatId, true);
    await api.rateConnection(chatId, false);
    final other = await ben.client.dio.get<dynamic>('/conversations');
    expect(jsonEncode(other.data), isNot(contains('enjoyed')));
    await api.rateConnection(chatId, null);
  }, skip: skip);

  test('a token refresh that was never saved does not sign anyone out', () async {
    final original = (await ada.storage.getRefreshToken())!;
    // Tokens issued within the same second are identical.
    await Future<void>.delayed(const Duration(milliseconds: 1100));
    await ada.storage.setTokens(accessToken: 'expired', refreshToken: original);
    await AuthApi(ada.client).me();
    final rotated = await ada.storage.getRefreshToken();
    expect(rotated, isNot(original));

    // The app was closed before it could save the new token.
    await ada.storage.setTokens(accessToken: 'expired', refreshToken: original);
    await AuthApi(ada.client).me();
    expect(await ada.storage.getRefreshToken(), rotated);
  }, skip: skip);

  test('settings and wallet load', () async {
    await SettingsApi(ada.client).updatePreferences({'privacy': {'showDistance': false}});
    expect((await SettingsApi(ada.client).getPreferences()).showDistance, isFalse);
    expect((await WalletApi(ada.client).packages()), isNotEmpty);
    await WalletApi(ada.client).fetchWallet();
  }, skip: skip);

  test('new members start with 30 delts', () async {
    final (wallet, history) = await WalletApi(ada.client).fetchWallet();
    expect(wallet.balance, 30);
    expect(history.single.title, 'Welcome gift');
  }, skip: skip);

  test('a call starts once both said hello, and says nothing about the other choice', () async {
    final adaLive = LiveMatchApi(ada.client, ada.storage);
    final benLive = LiveMatchApi(ben.client, ben.storage);
    for (final member in [ada, ben]) {
      await member.client.dio.put<dynamic>('/profiles/', data: {
        'location': {'latitude': 48.86, 'longitude': 2.35},
        'country': 'FR',
      });
    }
    expect(await adaLive.people(), isNull);
    await adaLive.setAvailability(30);
    await benLive.setAvailability(30);
    final person = (await adaLive.people())!.singleWhere((person) => person.userId == ben.id);
    expect(person.photos, isNotEmpty);
    final asked = await adaLive.hello(ben.id, agreedCost: 0);
    expect(asked.session, isNull);
    final hello = (await benLive.checkIn(ready: true)).call!;
    expect((hello.person!.userId, hello.sessionId), (ada.id, asked.ticket.id));
    final session = await benLive.answerHello(hello.sessionId);
    expect((await adaLive.status(asked.ticket.id)).session!.sessionId, session.sessionId);
    expect(session.participants, unorderedEquals([ada.id, ben.id]));
    expect((await WalletApi(ada.client).fetchWallet()).$1.balance, 30);

    // They have not met yet, so there is no one to add.
    await expectLater(
      adaLive.decide(session.sessionId, add: true),
      throwsA(isA<DioException>().having((e) => e.response?.statusCode, 'status', 409)),
    );
    expect((await benLive.connection(session.sessionId)).added, isFalse);
    await adaLive.leave(session.sessionId);
  }, skip: skip);

  test('a match can be called from the chat', () async {
    final adaLive = LiveMatchApi(ada.client, ada.storage);
    final benLive = LiveMatchApi(ben.client, ben.storage);
    final call = await adaLive.callMatch(
      conversationId: chatId,
      partnerId: ben.id,
      partnerName: 'ben',
    );
    expect(call.token.token, isNotEmpty);
    expect((await adaLive.checkIn(ready: false)).call, isNull);
    final ringing = (await benLive.checkIn(ready: false)).call!;
    expect(ringing.sessionId, call.sessionId);
    expect(ringing.conversationId, chatId);
    expect(ringing.callerId, ada.id);

    await benLive.leave(call.sessionId);
    expect((await benLive.checkIn(ready: false)).call, isNull);
    final trace = (await MatchesApi(ada.client, ada.id).messages(chatId)).messages.last;
    expect(trace.isMine, isTrue);
    expect(trace.call, CallOutcome.missed);
  }, skip: skip);

  test('a chat has photos, voices, answers, reactions and unsending, all of them live', () async {
    final (adas, bens) = (MatchesApi(ada.client, ada.id), MatchesApi(ben.client, ben.id));
    final events = <Map<String, dynamic>>[];
    final token = await ben.storage.getAccessToken();
    final socket = await WebSocket.connect(
      '${_url.replaceFirst('http', 'ws')}/live-match/events?token=$token',
    );
    addTearDown(socket.close);
    socket.listen((event) => events.add(jsonDecode('$event') as Map<String, dynamic>));

    await adas.showTyping(chatId, typing: true);
    final photo = await adas.sendMessage(
      chatId,
      '',
      mediaIds: [await adas.uploadPhoto(await _photo())],
    );
    expect(photo.preview, 'Photo');
    final voice = await adas.sendMessage(
      chatId,
      '',
      mediaIds: [await adas.uploadVoice(_voice, const Duration(milliseconds: 2500))],
    );
    expect(voice.media.single.duration, const Duration(milliseconds: 2500));
    await expectLater(
      adas.uploadVoice(utf8.encode('not a recording'), const Duration(seconds: 1)),
      throwsA(isA<DioException>()),
    );

    // The other person can open both, without signing in to the storage.
    final received = (await bens.messages(chatId)).messages;
    for (final message in received.where((m) => m.media.isNotEmpty)) {
      final file = await Dio().get<List<int>>(
        message.media.single.url,
        options: Options(responseType: ResponseType.bytes),
      );
      expect(file.data, isNotEmpty);
    }

    final answer = await bens.sendMessage(chatId, 'Nice!', replyToId: photo.id);
    expect((answer.replyTo!.text, answer.replyTo!.isMine), ('Photo', false));
    expect((await adas.react(answer, chatReactions.first)).reactions, {ada.id: '❤️'});
    expect((await adas.react(answer, null)).reactions, isEmpty);

    expect((await adas.unsend(photo)).deleted, isTrue);
    final after = (await bens.messages(chatId)).messages;
    expect(after.singleWhere((m) => m.id == photo.id).media, isEmpty);
    expect(after.singleWhere((m) => m.id == answer.id).replyTo, isNull);

    final latest = await bens.messages(chatId);
    expect(latest.messages.where((m) => !m.isMine).last.read, isTrue);
    await adas.markRead(chatId);
    await Future<void>.delayed(const Duration(milliseconds: 300));
    expect(
      events.map((event) => event['type']).toList(),
      [
        'connected', 'typing', 'message', 'message',
        'message_update', 'message_update', 'message_update', 'read',
      ],
    );
  }, skip: skip);

  test('an active member can still report, block and unmatch', () async {
    final safety = SafetyApi(ben.client);
    for (var i = 0; i < 12; i++) {
      await WalletApi(ben.client).fetchWallet();
    }
    await safety.submitReport(
      reportedUserId: ada.id,
      category: 'harassment',
      description: 'end to end check',
      conversationId: chatId,
    );
    await safety.blockUser(ada.id);
    expect((await safety.listBlockedUsers()).map((b) => b.userId), contains(ada.id));

    // Neither side can reach the other after a block.
    await expectLater(
      MatchesApi(ada.client, ada.id).sendMessage(chatId, 'still there?'),
      throwsA(isA<DioException>().having((e) => e.response?.statusCode, 'status', 403)),
    );
    expect(await MatchesApi(ben.client, ben.id).list(), isEmpty);
    expect(await MatchesApi(ada.client, ada.id).list(), isEmpty);

    await safety.unblockUser(ada.id);
    expect(await MatchesApi(ada.client, ada.id).list(), hasLength(1));
    await MatchesApi(ada.client, ada.id).unmatch(chatId);
    expect(await MatchesApi(ben.client, ben.id).list(), isEmpty);
  }, skip: skip);

  test('deleting the account revokes access', () async {
    await SettingsApi(ada.client).deleteAccount(_password);
    await expectLater(AuthApi(ada.client).signIn('nobody@example.com', _password), throwsA(anything));
    await expectLater(AuthApi(ada.client).me(), throwsA(isA<DioException>()));
  }, skip: skip);
}
