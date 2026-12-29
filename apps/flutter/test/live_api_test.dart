/// Runs the app's own API layer against a real Delta backend.
/// flutter test test/live_api_test.dart --dart-define=DELTA_E2E_URL=http://127.0.0.1:3000
library;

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
  }
}

void main() {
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
    expect(feed.likes!.left, anyOf(20, 30));
    expect(feed.cards.singleWhere((c) => c.userId == ben.id).languages, ['en', 'yo']);
    final liked = await DiscoveryApi(ada.client).swipe(ben.id, SwipeDirection.like);
    expect(liked.matched, isFalse);
    expect(liked.likes!.left, feed.likes!.left - 1);
    expect((await DiscoveryApi(ben.client).swipe(ada.id, SwipeDirection.like)).matched, isTrue);

    chatId = (await MatchesApi(ada.client, ada.id).list()).single.matchId;
    final sent = await MatchesApi(ada.client, ada.id).sendMessage(chatId, 'hi ben');
    expect(sent.isMine, isTrue);
    final received = await MatchesApi(ben.client, ben.id).messages(chatId);
    expect(received.single.text, 'hi ben');
    expect(received.single.isMine, isFalse);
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

  test('a random call is free and says nothing about the other choice', () async {
    final adaLive = LiveMatchApi(ada.client, ada.storage);
    final benLive = LiveMatchApi(ben.client, ben.storage);
    for (final member in [ada, ben]) {
      await member.client.dio.put<dynamic>('/profiles/', data: {
        'location': {'latitude': 48.86, 'longitude': 2.35},
        'country': 'FR',
      });
    }
    final waiting = await adaLive.search(const LiveSearch.random(worldwide: true));
    final found = await benLive.search(const LiveSearch.random(worldwide: true));
    final session = (found.session ?? (await adaLive.status(waiting.ticket.id)).session)!;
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
    final trace = (await MatchesApi(ada.client, ada.id).messages(chatId)).last;
    expect(trace.isMine, isTrue);
    expect(trace.call, CallOutcome.missed);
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
